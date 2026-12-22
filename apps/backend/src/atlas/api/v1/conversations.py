"""REST API endpoints for lightweight M6 conversations (`/api/v1/conversations`)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext, extract_request_metadata, get_app_settings
from atlas.auth.security import enforce_csrf_if_cookie_present
from atlas.conversations.schemas import (
    ConversationMessageResponse,
    ConversationResponse,
    ConversationStatus,
    CreateConversationMessageRequest,
    CreateConversationRequest,
    DeleteConversationResponse,
    PaginatedConversationMessagesResponse,
    PaginatedConversationsResponse,
    UpdateConversationRequest,
)
from atlas.conversations.service import ConversationMetadata, ConversationService
from atlas.core.config import Settings
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tools.enums import DataClassification

router = APIRouter(prefix="/conversations", tags=["conversations"])


@router.get("", response_model=PaginatedConversationsResponse)
async def list_conversations(
    conversation_status: ConversationStatus | None = Query(default=None, alias="status"),
    data_classification: DataClassification | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedConversationsResponse:
    return await ConversationService.list_conversations(
        db,
        user_id=auth.user.id,
        status=conversation_status,
        data_classification=data_classification.value if data_classification else None,
        query=q,
        limit=limit,
        offset=offset,
    )


@router.post(
    "",
    response_model=ConversationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_conversation(
    payload: CreateConversationRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> ConversationResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await ConversationService.create_conversation(
        db,
        user_id=auth.user.id,
        payload=payload,
        metadata=ConversationMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.get("/{conversation_id}", response_model=ConversationResponse)
async def get_conversation(
    conversation_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> ConversationResponse:
    return await ConversationService.get_conversation(
        db,
        user_id=auth.user.id,
        conversation_id=conversation_id,
    )


@router.patch("/{conversation_id}", response_model=ConversationResponse)
async def update_conversation(
    conversation_id: uuid.UUID,
    payload: UpdateConversationRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> ConversationResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await ConversationService.update_conversation(
        db,
        user_id=auth.user.id,
        conversation_id=conversation_id,
        payload=payload,
        metadata=ConversationMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.delete("/{conversation_id}", response_model=DeleteConversationResponse)
async def delete_conversation(
    conversation_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> DeleteConversationResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await ConversationService.delete_conversation(
        db,
        user_id=auth.user.id,
        conversation_id=conversation_id,
        metadata=ConversationMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.get(
    "/{conversation_id}/messages",
    response_model=PaginatedConversationMessagesResponse,
)
async def list_conversation_messages(
    conversation_id: uuid.UUID,
    after_sequence: int | None = Query(default=None, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedConversationMessagesResponse:
    return await ConversationService.list_messages(
        db,
        user_id=auth.user.id,
        conversation_id=conversation_id,
        after_sequence=after_sequence,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/{conversation_id}/messages",
    response_model=ConversationMessageResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_conversation_message(
    conversation_id: uuid.UUID,
    payload: CreateConversationMessageRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.CONVERSATIONS_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> ConversationMessageResponse:
    enforce_csrf_if_cookie_present(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    return await ConversationService.append_message(
        db,
        user_id=auth.user.id,
        conversation_id=conversation_id,
        payload=payload,
        metadata=ConversationMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
