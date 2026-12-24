"""Policy-gated memory/knowledge context retrieval, XML delimiting, and provenance logging."""

from __future__ import annotations

import html
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.core.config import Settings
from atlas.core.logging import get_logger
from atlas.memory.embedding import CLOUD_BLOCKED_CLASSIFICATIONS, scrub_memory_text
from atlas.memory.models import TaskMemoryRetrieval
from atlas.memory.retrieval import MemoryRetrievalService
from atlas.memory.schemas import MemorySearchHit, MemoryType, RetrievalMode
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.permissions import PermissionCode
from atlas.tools.enums import DataClassification
from atlas.users.models import UserPreference

logger = get_logger(__name__)

_VALID_MEMORY_SCOPES: frozenset[str] = frozenset(
    {"conversational", "preference", "episodic", "semantic", "procedural"}
)
_ALL_READ_SCOPES: frozenset[str] = _VALID_MEMORY_SCOPES | {"knowledge"}

_CLASSIFICATION_CEILINGS: dict[DataClassification, tuple[DataClassification, ...]] = {
    DataClassification.PUBLIC: (DataClassification.PUBLIC,),
    DataClassification.INTERNAL: (
        DataClassification.PUBLIC,
        DataClassification.INTERNAL,
    ),
    DataClassification.CONFIDENTIAL: (
        DataClassification.PUBLIC,
        DataClassification.INTERNAL,
        DataClassification.CONFIDENTIAL,
    ),
    DataClassification.LOCAL_PRIVATE: (
        DataClassification.PUBLIC,
        DataClassification.INTERNAL,
        DataClassification.CONFIDENTIAL,
        DataClassification.LOCAL_PRIVATE,
    ),
}


@dataclass(frozen=True, slots=True)
class MemoryReadPolicy:
    enabled: bool
    memory_types: tuple[MemoryType, ...] = ()
    include_knowledge: bool = False
    allowed_classifications: tuple[DataClassification, ...] = ()


@dataclass(slots=True)
class PlanningMemoryContext:
    items: list[MemorySearchHit] = field(default_factory=list)
    memory_xml: str | None = None
    knowledge_xml: str | None = None
    retrieval_mode: RetrievalMode = "lexical_only"
    degraded: bool = False
    degraded_reason: str | None = None


def _sanitize_untrusted_text(text: str, *, max_chars: int) -> str:
    """Scrub secrets, truncate, and HTML-escape XML angle brackets to block tag breakout."""
    scrubbed, _ = scrub_memory_text(text)
    normalized = scrubbed.strip()
    if len(normalized) > max_chars:
        cutoff = max(1, max_chars - 3)
        normalized = f"{normalized[:cutoff].rstrip()}..."
    return html.escape(normalized, quote=False)


def _format_entry_line(hit: MemorySearchHit, *, index: int, max_excerpt_chars: int) -> str:
    title = _sanitize_untrusted_text(hit.title or "Untitled", max_chars=120)
    excerpt = _sanitize_untrusted_text(hit.excerpt, max_chars=max_excerpt_chars)
    kind_label = hit.memory_type or hit.source_kind
    cls_label = html.escape(hit.data_classification, quote=False)
    conv_attr = (
        f' conversation_id="{html.escape(str(hit.source_conversation_id), quote=False)}"'
        if hit.source_conversation_id is not None
        else ""
    )
    return (
        f'<item index="{index}" kind="{html.escape(kind_label, quote=False)}" '
        f'classification="{cls_label}"{conv_attr}>\n'
        f"Title: {title}\n"
        f"{excerpt}\n"
        f"</item>"
    )


def resolve_memory_read_policy(
    *,
    auth: AuthContext,
    available_agents: Sequence[dict[str, Any]],
    data_classification: DataClassification,
    provider_deployment_scope: str,
    execution_preferences: dict[str, Any] | None = None,
) -> MemoryReadPolicy:
    """Compute effective memory/knowledge read policy honoring RBAC, agent policy & privacy."""
    prefs = execution_preferences or {}
    if prefs.get("memory_enabled") is False:
        return MemoryReadPolicy(enabled=False)
    if PermissionCode.MEMORIES_READ_OWN.value not in auth.permissions:
        return MemoryReadPolicy(enabled=False)

    # Union declared read_scopes across agents available to this plan.
    agent_scopes: set[str] = set()
    for agent in available_agents:
        policy = agent.get("memory_policy")
        if not isinstance(policy, dict):
            continue
        raw_scopes = policy.get("read_scopes")
        if not isinstance(raw_scopes, list):
            continue
        for scope in raw_scopes:
            if isinstance(scope, str):
                cleaned = scope.strip().lower()
                if cleaned in _ALL_READ_SCOPES:
                    agent_scopes.add(cleaned)

    if not agent_scopes:
        return MemoryReadPolicy(enabled=False)

    # Task-level memory_scopes may only narrow (never widen) agent-declared scopes.
    raw_pref_scopes = prefs.get("memory_scopes")
    if isinstance(raw_pref_scopes, list):
        requested = {
            s.strip().lower()
            for s in raw_pref_scopes
            if isinstance(s, str) and s.strip().lower() in _ALL_READ_SCOPES
        }
        effective_scopes = agent_scopes & requested
    else:
        effective_scopes = agent_scopes

    memory_types: tuple[MemoryType, ...] = tuple(
        sorted(s for s in effective_scopes if s in _VALID_MEMORY_SCOPES)  # type: ignore[misc]
    )
    include_knowledge = (
        "knowledge" in effective_scopes
        and PermissionCode.KNOWLEDGE_READ_OWN.value in auth.permissions
        and prefs.get("include_knowledge") is not False
    )
    if not memory_types and not include_knowledge:
        return MemoryReadPolicy(enabled=False)

    ceiling = _CLASSIFICATION_CEILINGS.get(
        data_classification, (DataClassification.PUBLIC, DataClassification.INTERNAL)
    )
    if provider_deployment_scope != "local":
        # Fail-closed cloud gate: confidential & local_private NEVER enter non-local prompts.
        allowed_classes = tuple(c for c in ceiling if c not in CLOUD_BLOCKED_CLASSIFICATIONS)
    else:
        allowed_classes = ceiling

    if not allowed_classes:
        return MemoryReadPolicy(enabled=False)

    return MemoryReadPolicy(
        enabled=True,
        memory_types=memory_types,
        include_knowledge=include_knowledge,
        allowed_classifications=allowed_classes,
    )


def format_planning_context(
    hits: Sequence[MemorySearchHit],
    *,
    policy: MemoryReadPolicy,
    provider_deployment_scope: str,
    settings: Settings,
    retrieval_mode: RetrievalMode = "lexical_only",
) -> PlanningMemoryContext:
    """Apply policy defense-in-depth, char/count budgets, and untrusted XML delimiters."""
    if not policy.enabled or not hits:
        return PlanningMemoryContext(retrieval_mode=retrieval_mode)

    allowed_cls_values = {c.value for c in policy.allowed_classifications}
    allowed_mem_types = set(policy.memory_types)

    max_memories = settings.memory_retrieval_max_memories
    max_chunks = settings.memory_retrieval_max_chunks
    max_excerpt_chars = settings.memory_excerpt_max_chars
    total_budget = settings.memory_context_max_chars

    mem_open = '<retrieved_memory_context untrusted="true">\n'
    mem_close = "\n</retrieved_memory_context>"
    know_open = '<retrieved_knowledge_context untrusted="true">\n'
    know_close = "\n</retrieved_knowledge_context>"

    kept_hits: list[MemorySearchHit] = []
    mem_lines: list[str] = []
    know_lines: list[str] = []
    used_chars = 0

    for hit in hits:
        # Defense-in-depth privacy & scope enforcement.
        if hit.data_classification not in allowed_cls_values:
            continue
        if (
            provider_deployment_scope != "local"
            and hit.data_classification
            in {c.value for c in CLOUD_BLOCKED_CLASSIFICATIONS}
        ):
            continue

        if hit.source_kind == "memory":
            if hit.memory_type not in allowed_mem_types:
                continue
            if len(mem_lines) >= max_memories:
                continue
            line = _format_entry_line(
                hit, index=len(mem_lines) + 1, max_excerpt_chars=max_excerpt_chars
            )
            overhead = (len(mem_open) + len(mem_close)) if not mem_lines else 1
            if used_chars + overhead + len(line) > total_budget:
                continue
            used_chars += overhead + len(line)
            mem_lines.append(line)
            kept_hits.append(hit)
        elif hit.source_kind == "knowledge_chunk":
            if not policy.include_knowledge:
                continue
            if len(know_lines) >= max_chunks:
                continue
            line = _format_entry_line(
                hit, index=len(know_lines) + 1, max_excerpt_chars=max_excerpt_chars
            )
            overhead = (len(know_open) + len(know_close)) if not know_lines else 1
            if used_chars + overhead + len(line) > total_budget:
                continue
            used_chars += overhead + len(line)
            know_lines.append(line)
            kept_hits.append(hit)

    memory_xml = f"{mem_open}" + "\n".join(mem_lines) + f"{mem_close}" if mem_lines else None
    knowledge_xml = (
        f"{know_open}" + "\n".join(know_lines) + f"{know_close}" if know_lines else None
    )
    return PlanningMemoryContext(
        items=kept_hits,
        memory_xml=memory_xml,
        knowledge_xml=knowledge_xml,
        retrieval_mode=retrieval_mode,
    )


class MemoryContextService:
    """Fault-isolated retrieval and provenance tracking for task planning."""

    @staticmethod
    async def retrieve_for_planning(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        auth: AuthContext,
        objective: str,
        conversation_id: uuid.UUID | None,
        available_agents: Sequence[dict[str, Any]],
        data_classification: DataClassification,
        provider_deployment_scope: str,
        execution_preferences: dict[str, Any] | None,
        settings: Settings,
        provider_registry: ProviderRegistry,
    ) -> PlanningMemoryContext:
        policy = resolve_memory_read_policy(
            auth=auth,
            available_agents=available_agents,
            data_classification=data_classification,
            provider_deployment_scope=provider_deployment_scope,
            execution_preferences=execution_preferences,
        )
        if not policy.enabled:
            return PlanningMemoryContext()

        try:
            # Isolate retrieval inside a savepoint so failures never abort the caller's
            # transaction or expire attached ORM objects (e.g. `auth.user`).
            async with db.begin_nested():
                pref = await db.scalar(
                    sa.select(UserPreference).where(UserPreference.user_id == user_id)
                )
                opt_in = bool(pref.data_sharing_opt_in) if pref is not None else False

                combined: dict[tuple[str, uuid.UUID], MemorySearchHit] = {}
                retrieval_mode: RetrievalMode = "lexical_only"
                search_limit = min(
                    50,
                    settings.memory_retrieval_max_memories
                    + settings.memory_retrieval_max_chunks,
                )

                # Prioritize conversation-scoped memories when the task is linked to a thread.
                if conversation_id is not None and policy.memory_types:
                    conv_resp = await MemoryRetrievalService.search(
                        db,
                        user_id=user_id,
                        query=objective[:1000],
                        settings=settings,
                        provider_registry=provider_registry,
                        user_data_sharing_opt_in=opt_in,
                        memory_types=policy.memory_types,
                        data_classifications=policy.allowed_classifications,
                        source_conversation_id=conversation_id,
                        include_knowledge=False,
                        limit=settings.memory_retrieval_max_memories,
                    )
                    if conv_resp.retrieval_mode == "hybrid":
                        retrieval_mode = "hybrid"
                    for hit in conv_resp.hits:
                        combined[(hit.source_kind, hit.id)] = hit

                general_resp = await MemoryRetrievalService.search(
                    db,
                    user_id=user_id,
                    query=objective[:1000],
                    settings=settings,
                    provider_registry=provider_registry,
                    user_data_sharing_opt_in=opt_in,
                    memory_types=policy.memory_types if policy.memory_types else None,
                    data_classifications=policy.allowed_classifications,
                    include_knowledge=policy.include_knowledge,
                    limit=search_limit,
                )
                if general_resp.retrieval_mode == "hybrid":
                    retrieval_mode = "hybrid"
                for hit in general_resp.hits:
                    key = (hit.source_kind, hit.id)
                    if key not in combined:
                        combined[key] = hit

            return format_planning_context(
                list(combined.values()),
                policy=policy,
                provider_deployment_scope=provider_deployment_scope,
                settings=settings,
                retrieval_mode=retrieval_mode,
            )
        except Exception as exc:
            # Fault isolation: never block M4/M5 planning on retrieval/embedding outages.
            logger.warning(
                "memory_retrieval_degraded",
                error=type(exc).__name__,
            )
            return PlanningMemoryContext(
                items=[],
                memory_xml=None,
                knowledge_xml=None,
                retrieval_mode="lexical_only",
                degraded=True,
                degraded_reason=type(exc).__name__,
            )

    @staticmethod
    async def record_task_retrievals(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        plan_id: uuid.UUID | None,
        user_id: uuid.UUID,
        context: PlanningMemoryContext,
    ) -> list[TaskMemoryRetrieval]:
        """Stage provenance rows inside the caller's transaction (caller commits)."""
        rows: list[TaskMemoryRetrieval] = []
        for hit in context.items:
            row = TaskMemoryRetrieval(
                id=uuid.uuid4(),
                task_id=task_id,
                plan_id=plan_id,
                user_id=user_id,
                source_kind=hit.source_kind,
                memory_id=hit.id if hit.source_kind == "memory" else None,
                document_id=hit.document_id if hit.source_kind == "knowledge_chunk" else None,
                chunk_id=hit.id if hit.source_kind == "knowledge_chunk" else None,
                retrieval_mode=hit.retrieval_mode,
                score=float(hit.rrf_score),
                excerpt=hit.excerpt[:800],
                metadata_json={
                    "title": hit.title,
                    "memory_type": hit.memory_type,
                    "trust_level": hit.trust_level,
                    "data_classification": hit.data_classification,
                    "vector_score": hit.vector_score,
                    "lexical_score": hit.lexical_score,
                    "source_conversation_id": (
                        str(hit.source_conversation_id)
                        if hit.source_conversation_id is not None
                        else None
                    ),
                },
            )
            db.add(row)
            rows.append(row)
        return rows
