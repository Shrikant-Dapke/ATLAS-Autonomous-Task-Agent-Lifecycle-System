"""REST API endpoints for the M6 Knowledge Document Pipeline (`/api/v1/knowledge`)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_artifact_store,
    get_knowledge_enqueue_fn,
    get_knowledge_storage,
    get_provider_registry,
)
from atlas.auth.security import enforce_csrf_if_cookie_present
from atlas.core.config import Settings
from atlas.core.errors import AtlasError
from atlas.db.session import get_db_session
from atlas.execution.artifacts import ArtifactStore
from atlas.knowledge.schemas import (
    CreateKnowledgeFromArtifactRequest,
    CreateKnowledgeTextRequest,
    DeleteKnowledgeDocumentResponse,
    IndexingStatus,
    KnowledgeDocumentResponse,
    PaginatedDocumentChunksResponse,
    PaginatedKnowledgeDocumentsResponse,
    UpdateKnowledgeDocumentRequest,
)
from atlas.knowledge.service import EnqueueKnowledgeIndexFn, KnowledgeMetadata, KnowledgeService
from atlas.knowledge.storage import KnowledgeStorage
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tools.enums import DataClassification

router = APIRouter(prefix="/knowledge", tags=["knowledge"])


def _parse_tags_form(raw_tags: str | None) -> list[str]:
    if not raw_tags:
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for part in raw_tags.split(","):
        tag = part.strip().lower()
        if tag and len(tag) <= 40 and tag not in seen:
            seen.add(tag)
            cleaned.append(tag)
        if len(cleaned) >= 20:
            break
    return cleaned


@router.get("/documents", response_model=PaginatedKnowledgeDocumentsResponse)
async def list_knowledge_documents(
    indexing_status: IndexingStatus | None = Query(default=None),
    data_classification: DataClassification | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedKnowledgeDocumentsResponse:
    return await KnowledgeService.list_documents(
        db,
        user_id=auth.user.id,
        indexing_status=indexing_status,
        data_classification=data_classification.value if data_classification else None,
        query=q,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/documents",
    response_model=KnowledgeDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_knowledge_text_document(
    payload: CreateKnowledgeTextRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    storage: KnowledgeStorage = Depends(get_knowledge_storage),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    enqueue_fn: EnqueueKnowledgeIndexFn | None = Depends(get_knowledge_enqueue_fn),
) -> KnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await KnowledgeService.create_text_document(
        db,
        user_id=auth.user.id,
        payload=payload,
        settings=settings,
        storage=storage,
        provider_registry=provider_registry,
        enqueue_fn=enqueue_fn,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post(
    "/documents/upload",
    response_model=KnowledgeDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_knowledge_document(
    request: Request,
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    data_classification: DataClassification = Form(default=DataClassification.INTERNAL),
    tags: str | None = Form(default=None),
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    storage: KnowledgeStorage = Depends(get_knowledge_storage),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    enqueue_fn: EnqueueKnowledgeIndexFn | None = Depends(get_knowledge_enqueue_fn),
) -> KnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    # Bounded streaming read (max_bytes + 1) to prevent memory exhaustion on huge uploads.
    raw_bytes = await file.read(settings.knowledge_max_bytes + 1)
    if len(raw_bytes) > settings.knowledge_max_bytes:
        raise AtlasError(
            code="DOCUMENT_TOO_LARGE",
            message=(
                f"Document exceeds maximum allowed size of {settings.knowledge_max_bytes} bytes."
            ),
            status_code=413,
            details={"max_bytes": settings.knowledge_max_bytes},
        )
    meta = extract_request_metadata(request, settings=settings)
    return await KnowledgeService.upload_document(
        db,
        user_id=auth.user.id,
        filename=file.filename or "upload.txt",
        declared_media_type=file.content_type,
        data=raw_bytes,
        title=title,
        data_classification=data_classification,
        tags=_parse_tags_form(tags),
        settings=settings,
        storage=storage,
        provider_registry=provider_registry,
        enqueue_fn=enqueue_fn,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post(
    "/documents/from-artifact/{artifact_id}",
    response_model=KnowledgeDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def ingest_knowledge_from_artifact(
    artifact_id: uuid.UUID,
    payload: CreateKnowledgeFromArtifactRequest,
    request: Request,
    auth: AuthContext = Depends(
        require_permissions(PermissionCode.KNOWLEDGE_WRITE_OWN, PermissionCode.ARTIFACTS_READ_OWN)
    ),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    storage: KnowledgeStorage = Depends(get_knowledge_storage),
    artifact_store: ArtifactStore = Depends(get_artifact_store),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    enqueue_fn: EnqueueKnowledgeIndexFn | None = Depends(get_knowledge_enqueue_fn),
) -> KnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await KnowledgeService.ingest_from_artifact(
        db,
        user_id=auth.user.id,
        artifact_id=artifact_id,
        payload=payload,
        settings=settings,
        storage=storage,
        artifact_store=artifact_store,
        provider_registry=provider_registry,
        enqueue_fn=enqueue_fn,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.get("/documents/{document_id}", response_model=KnowledgeDocumentResponse)
async def get_knowledge_document(
    document_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> KnowledgeDocumentResponse:
    return await KnowledgeService.get_document(
        db, user_id=auth.user.id, document_id=document_id
    )


@router.get(
    "/documents/{document_id}/chunks",
    response_model=PaginatedDocumentChunksResponse,
)
async def list_knowledge_document_chunks(
    document_id: uuid.UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedDocumentChunksResponse:
    return await KnowledgeService.list_chunks(
        db,
        user_id=auth.user.id,
        document_id=document_id,
        limit=limit,
        offset=offset,
    )


@router.patch("/documents/{document_id}", response_model=KnowledgeDocumentResponse)
async def update_knowledge_document(
    document_id: uuid.UUID,
    payload: UpdateKnowledgeDocumentRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> KnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await KnowledgeService.update_document(
        db,
        user_id=auth.user.id,
        document_id=document_id,
        payload=payload,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post("/documents/{document_id}/reindex", response_model=KnowledgeDocumentResponse)
async def reindex_knowledge_document(
    document_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    storage: KnowledgeStorage = Depends(get_knowledge_storage),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    enqueue_fn: EnqueueKnowledgeIndexFn | None = Depends(get_knowledge_enqueue_fn),
) -> KnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await KnowledgeService.reindex_document(
        db,
        user_id=auth.user.id,
        document_id=document_id,
        settings=settings,
        storage=storage,
        provider_registry=provider_registry,
        enqueue_fn=enqueue_fn,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.delete("/documents/{document_id}", response_model=DeleteKnowledgeDocumentResponse)
async def delete_knowledge_document(
    document_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.KNOWLEDGE_DELETE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    storage: KnowledgeStorage = Depends(get_knowledge_storage),
) -> DeleteKnowledgeDocumentResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    deleted_id = await KnowledgeService.delete_document(
        db,
        user_id=auth.user.id,
        document_id=document_id,
        storage=storage,
        metadata=KnowledgeMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    return DeleteKnowledgeDocumentResponse(id=deleted_id)
