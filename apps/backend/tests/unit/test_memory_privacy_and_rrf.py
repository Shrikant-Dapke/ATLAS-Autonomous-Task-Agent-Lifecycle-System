"""Unit tests for M6 secret scrubbing, cloud embedding privacy gate, RRF, and expiry."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.memory.embedding import EmbeddingService, compute_content_hash, scrub_memory_text
from atlas.memory.models import Memory
from atlas.memory.retrieval import (
    _build_pg_or_websearch_query,
    _extract_meaningful_tokens,
    _lexical_overlap_score,
    compute_rrf_score,
)
from atlas.memory.service import MemoryService
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
)
from atlas.providers.errors import ProviderUnavailableError
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification


class _SpyEmbeddingProvider(LLMProvider):
    provider_name = "gemini"
    deployment_scope = "cloud"

    def __init__(
        self,
        *,
        dims: int = 768,
        fail: Exception | None = None,
        wrong_dims: int | None = None,
        scope: str = "cloud",
    ) -> None:
        self.deployment_scope = scope  # type: ignore[assignment]
        self.dims = dims
        self.fail = fail
        self.wrong_dims = wrong_dims
        self.calls: list[tuple[list[str], int | None]] = []

    async def generate(self, request: LLMRequest) -> LLMResponse:
        raise NotImplementedError

    async def generate_structured(self, request: LLMRequest, schema: type[SchemaT]) -> LLMResponse:
        raise NotImplementedError

    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        self.calls.append((list(texts), output_dimensionality))
        if self.fail is not None:
            raise self.fail
        out_dims = (
            self.wrong_dims
            if self.wrong_dims is not None
            else (output_dimensionality or self.dims)
        )
        return EmbeddingResponse(
            provider=self.provider_name,
            model=model or "gemini-embedding-001",
            embeddings=[[0.25] * out_dims for _ in texts],
            dimensions=out_dims,
        )

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(provider=self.provider_name, healthy=True)


def _registry_with(provider: LLMProvider) -> ProviderRegistry:
    reg = ProviderRegistry()
    reg.register(provider)
    return reg


def test_scrub_memory_text_redacts_secrets_and_preserves_prose() -> None:
    raw = (
        "Use Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc "
        "and api_key=supersecretvalue123 plus AKIAIOSFODNN7EXAMPLE "
        "and sk-testtoken1234567890 for staging notes."
    )
    cleaned, redacted = scrub_memory_text(raw)
    assert redacted is True
    assert "eyJhbGciOi" not in cleaned
    assert "supersecretvalue123" not in cleaned
    assert "AKIAIOSFODNN7EXAMPLE" not in cleaned
    assert "sk-testtoken1234567890" not in cleaned
    assert "staging notes." in cleaned
    assert "[REDACTED]" in cleaned

    safe, safe_redacted = scrub_memory_text("User prefers concise bullet summaries.")
    assert safe_redacted is False
    assert safe == "User prefers concise bullet summaries."


def test_compute_content_hash_normalizes_whitespace_and_title_case() -> None:
    h1 = compute_content_hash("  My Note ", "hello   world")
    h2 = compute_content_hash("my note", "hello world")
    assert h1 == h2


@pytest.mark.asyncio
async def test_cloud_embedding_privacy_gate_is_strictly_fail_closed(
    test_settings: Settings,
) -> None:
    spy = _SpyEmbeddingProvider()
    reg = _registry_with(spy)
    cfg = test_settings.model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": True,
            "memory_embedding_dimensions": 768,
        }
    )

    # 1. local_private and confidential NEVER call cloud provider even with opt-in=True
    for blocked in (DataClassification.LOCAL_PRIVATE, DataClassification.CONFIDENTIAL):
        res = await EmbeddingService.embed_text(
            "sensitive local context",
            data_classification=blocked,
            user_data_sharing_opt_in=True,
            settings=cfg,
            provider_registry=reg,
        )
        assert res.vector is None
        assert res.status == "skipped_policy"
    assert spy.calls == []

    # 2. internal/public blocked when user_data_sharing_opt_in=False
    res_no_opt = await EmbeddingService.embed_text(
        "team prefers concise markdown reports",
        data_classification=DataClassification.INTERNAL,
        user_data_sharing_opt_in=False,
        settings=cfg,
        provider_registry=reg,
    )
    assert res_no_opt.vector is None
    assert res_no_opt.status == "skipped_policy"
    assert spy.calls == []

    # 3. internal/public blocked when global cloud embeddings switch is False
    cfg_disabled = cfg.model_copy(update={"memory_cloud_embeddings_enabled": False})
    res_disabled = await EmbeddingService.embed_text(
        "team prefers concise markdown reports",
        data_classification=DataClassification.PUBLIC,
        user_data_sharing_opt_in=True,
        settings=cfg_disabled,
        provider_registry=reg,
    )
    assert res_disabled.vector is None
    assert res_disabled.status == "skipped_policy"
    assert spy.calls == []

    # 4. Eligible internal + opt-in=True + cloud enabled embeds at 768 dims & scrubs secrets
    res_ok = await EmbeddingService.embed_text(
        "deploy note password=mysecretpassword123",
        data_classification=DataClassification.INTERNAL,
        user_data_sharing_opt_in=True,
        settings=cfg,
        provider_registry=reg,
    )
    assert res_ok.status == "ready"
    assert res_ok.dimensions == 768
    assert res_ok.vector is not None and len(res_ok.vector) == 768
    assert spy.calls[-1][1] == 768
    assert "mysecretpassword123" not in spy.calls[-1][0][0]

    # 5. Query targeting only local_private/confidential NEVER calls cloud provider
    spy.calls.clear()
    q_blocked = await EmbeddingService.embed_query(
        "private salary",
        allowed_classifications=[DataClassification.LOCAL_PRIVATE, DataClassification.CONFIDENTIAL],
        user_data_sharing_opt_in=True,
        settings=cfg,
        provider_registry=reg,
    )
    assert q_blocked.status == "skipped_policy"
    assert q_blocked.vector is None
    assert spy.calls == []


@pytest.mark.asyncio
async def test_embedding_provider_outage_and_dimension_mismatch_fail_gracefully(
    test_settings: Settings,
) -> None:
    cfg = test_settings.model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": True,
            "memory_embedding_dimensions": 768,
        }
    )

    outage_reg = _registry_with(
        _SpyEmbeddingProvider(fail=ProviderUnavailableError("gemini", "503"))
    )
    res_outage = await EmbeddingService.embed_text(
        "safe note",
        data_classification=DataClassification.INTERNAL,
        user_data_sharing_opt_in=True,
        settings=cfg,
        provider_registry=outage_reg,
    )
    assert res_outage.vector is None
    assert res_outage.status == "failed"

    bad_dim_reg = _registry_with(_SpyEmbeddingProvider(wrong_dims=128))
    res_bad_dim = await EmbeddingService.embed_text(
        "safe note",
        data_classification=DataClassification.INTERNAL,
        user_data_sharing_opt_in=True,
        settings=cfg,
        provider_registry=bad_dim_reg,
    )
    assert res_bad_dim.vector is None
    assert res_bad_dim.status == "failed"
    assert res_bad_dim.dimensions == 128


def test_rrf_score_prefers_dual_rank_matches() -> None:
    both_top = compute_rrf_score(vector_rank=1, lexical_rank=1)
    vec_only = compute_rrf_score(vector_rank=1, lexical_rank=None)
    lex_only = compute_rrf_score(vector_rank=None, lexical_rank=1)
    assert both_top > vec_only == lex_only
    assert compute_rrf_score(vector_rank=None, lexical_rank=None) == 0.0


@pytest.mark.asyncio
async def test_expire_stale_memories_marks_expired_and_clears_vectors(
    db_session: AsyncSession,
) -> None:
    user = User(email="expiry@example.com")
    db_session.add(user)
    await db_session.flush()

    past = datetime.now(UTC) - timedelta(minutes=5)
    future = datetime.now(UTC) + timedelta(days=2)

    stale = Memory(
        id=uuid.uuid4(),
        user_id=user.id,
        memory_type="semantic",
        status="active",
        trust_level="verified",
        data_classification="internal",
        content="Expired note",
        content_hash=compute_content_hash(None, "Expired note"),
        tags=[],
        metadata_json={},
        source_type="user",
        confidence=1.0,
        embedding=[0.1] * 768,
        embedding_provider="gemini",
        embedding_model="gemini-embedding-001",
        embedding_dimensions=768,
        embedding_status="ready",
        expires_at=past,
    )
    fresh = Memory(
        id=uuid.uuid4(),
        user_id=user.id,
        memory_type="semantic",
        status="active",
        trust_level="verified",
        data_classification="internal",
        content="Fresh note",
        content_hash=compute_content_hash(None, "Fresh note"),
        tags=[],
        metadata_json={},
        source_type="user",
        confidence=1.0,
        embedding=[0.2] * 768,
        embedding_provider="gemini",
        embedding_model="gemini-embedding-001",
        embedding_dimensions=768,
        embedding_status="ready",
        expires_at=future,
    )
    db_session.add_all([stale, fresh])
    await db_session.commit()

    expired_count = await MemoryService.expire_stale_memories(db_session)
    assert expired_count == 1

    await db_session.refresh(stale)
    await db_session.refresh(fresh)
    assert stale.status == "expired"
    assert stale.embedding is None
    assert stale.embedding_status == "skipped_policy"
    assert fresh.status == "active"
    assert fresh.embedding is not None


def test_extract_meaningful_tokens_strips_stopwords_sanitizes_and_caps() -> None:
    noisy = (
        "Please prepare the release & | ! () ; -- checklist with "
        "canary metrics rollback readiness deployment verification health "
        "smoke staging production monitoring alerts extra_one extra_two"
    )
    tokens = _extract_meaningful_tokens(noisy)
    assert "please" not in tokens
    assert "the" not in tokens
    assert "with" not in tokens
    assert all(tok.replace("_", "").isalnum() for tok in tokens)
    assert len(tokens) == 12
    assert tokens[0] == "prepare"
    assert tokens[1] == "release"

    # Deduplication preserves order
    assert _extract_meaningful_tokens("canary Canary CHECKLIST") == ["canary", "checklist"]


def test_build_pg_or_websearch_query_requires_two_safe_tokens() -> None:
    assert _build_pg_or_websearch_query([]) is None
    assert _build_pg_or_websearch_query(["canary"]) is None
    assert _build_pg_or_websearch_query(["canary", "bad|token", "drop;"]) is None
    assert _build_pg_or_websearch_query(["canary", "release", "rollback"]) == (
        "canary OR release OR rollback"
    )


def test_sqlite_lexical_overlap_parity_and_noise_guardrails() -> None:
    exact = _lexical_overlap_score(
        "canary metrics rollback",
        "Verify canary metrics and rollback readiness before promotion.",
    )
    partial_four = _lexical_overlap_score(
        "prepare tonight release checklist canary metrics rollback",
        "Release checklist policy: verify canary metrics and rollback readiness.",
    )
    noisy_single = _lexical_overlap_score(
        "prepare tonight release checklist canary metrics rollback",
        "Prepare Friday team lunch options.",
    )
    partial_two = _lexical_overlap_score(
        "canary tonight",
        "Always check canary metrics before deploying.",
    )

    assert exact == 1.0
    assert 0.0 < partial_four <= 0.5
    assert exact > partial_four
    assert noisy_single == 0.0
    assert 0.0 < partial_two <= 0.5
