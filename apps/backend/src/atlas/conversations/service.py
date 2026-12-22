"""Service layer for lightweight M6 conversations, sequenced messages, and linking."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import cast

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.service import AuditService
from atlas.conversations.models import Conversation, ConversationMessage
from atlas.conversations.schemas import (
    ConversationMessageResponse,
    ConversationResponse,
    ConversationStatus,
    CreateConversationMessageRequest,
    CreateConversationRequest,
    DeleteConversationResponse,
    MessageRole,
    PaginatedConversationMessagesResponse,
    PaginatedConversationsResponse,
    UpdateConversationRequest,
)
from atlas.core.errors import ConflictError, NotFoundError
from atlas.memory.models import Memory
from atlas.tasks.models import Task


@dataclass(slots=True)
class ConversationMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _to_conversation_response(
    row: Conversation,
    *,
    message_count: int,
    linked_task_count: int,
) -> ConversationResponse:
    return ConversationResponse(
        id=row.id,
        title=row.title,
        status=cast(ConversationStatus, row.status),
        data_classification=row.data_classification,
        metadata=dict(row.metadata_json or {}),
        message_count=message_count,
        linked_task_count=linked_task_count,
        last_message_at=row.last_message_at,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _to_message_response(row: ConversationMessage) -> ConversationMessageResponse:
    return ConversationMessageResponse(
        id=row.id,
        conversation_id=row.conversation_id,
        sequence=row.sequence,
        role=cast(MessageRole, row.role),
        content=row.content,
        linked_task_id=row.linked_task_id,
        metadata=dict(row.metadata_json or {}),
        created_at=row.created_at,
    )


class ConversationService:
    """Strict owner-scoped CRUD and concurrency-safe message sequencing."""

    @staticmethod
    async def _load_counts(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_ids: list[uuid.UUID],
    ) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, int]]:
        if not conversation_ids:
            return {}, {}

        msg_rows = (
            await db.execute(
                sa.select(
                    ConversationMessage.conversation_id,
                    sa.func.count(ConversationMessage.id),
                )
                .where(
                    ConversationMessage.user_id == user_id,
                    ConversationMessage.conversation_id.in_(conversation_ids),
                )
                .group_by(ConversationMessage.conversation_id)
            )
        ).all()
        msg_counts = {cid: int(cnt) for cid, cnt in msg_rows}

        task_rows = (
            await db.execute(
                sa.select(
                    Task.conversation_id,
                    sa.func.count(Task.id),
                )
                .where(
                    Task.user_id == user_id,
                    Task.conversation_id.in_(conversation_ids),
                )
                .group_by(Task.conversation_id)
            )
        ).all()
        task_counts = {cid: int(cnt) for cid, cnt in task_rows if cid is not None}
        return msg_counts, task_counts

    @staticmethod
    async def _get_owned_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        for_update: bool = False,
    ) -> Conversation:
        stmt = sa.select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user_id,
        )
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        conv = await db.scalar(stmt)
        if conv is None:
            raise NotFoundError(
                message="Conversation not found.",
                code="CONVERSATION_NOT_FOUND",
            )
        return conv

    @staticmethod
    async def create_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: CreateConversationRequest,
        metadata: ConversationMetadata | None = None,
    ) -> ConversationResponse:
        meta = metadata or ConversationMetadata()
        now = datetime.now(UTC)
        conv = Conversation(
            user_id=user_id,
            title=payload.title,
            status="active",
            data_classification=payload.data_classification.value,
            metadata_json=dict(payload.metadata),
            created_at=now,
            updated_at=now,
        )
        db.add(conv)
        await db.flush()

        await AuditService.record(
            db,
            "conversation.created",
            user_id=user_id,
            resource_type="conversation",
            resource_id=conv.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"data_classification": conv.data_classification},
        )
        await db.commit()
        await db.refresh(conv)
        return _to_conversation_response(conv, message_count=0, linked_task_count=0)

    @staticmethod
    async def list_conversations(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        status: ConversationStatus | None = None,
        data_classification: str | None = None,
        query: str | None = None,
        limit: int = 25,
        offset: int = 0,
    ) -> PaginatedConversationsResponse:
        clamped_limit = max(1, min(limit, 100))
        clamped_offset = max(0, offset)

        filters = [Conversation.user_id == user_id]
        if status is not None:
            filters.append(Conversation.status == status)
        if data_classification is not None:
            filters.append(Conversation.data_classification == data_classification)
        if query is not None and query.strip():
            escaped = _escape_like(query.strip())
            filters.append(Conversation.title.ilike(f"%{escaped}%", escape="\\"))

        total = int(
            await db.scalar(sa.select(sa.func.count(Conversation.id)).where(*filters)) or 0
        )
        rows = list(
            (
                await db.scalars(
                    sa.select(Conversation)
                    .where(*filters)
                    .order_by(
                        sa.func.coalesce(
                            Conversation.last_message_at, Conversation.updated_at
                        ).desc(),
                        Conversation.created_at.desc(),
                    )
                    .limit(clamped_limit)
                    .offset(clamped_offset)
                )
            ).all()
        )
        msg_counts, task_counts = await ConversationService._load_counts(
            db, user_id=user_id, conversation_ids=[row.id for row in rows]
        )
        items = [
            _to_conversation_response(
                row,
                message_count=msg_counts.get(row.id, 0),
                linked_task_count=task_counts.get(row.id, 0),
            )
            for row in rows
        ]
        return PaginatedConversationsResponse(
            items=items,
            total=total,
            limit=clamped_limit,
            offset=clamped_offset,
        )

    @staticmethod
    async def get_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
    ) -> ConversationResponse:
        conv = await ConversationService._get_owned_conversation(
            db, user_id=user_id, conversation_id=conversation_id
        )
        msg_counts, task_counts = await ConversationService._load_counts(
            db, user_id=user_id, conversation_ids=[conv.id]
        )
        return _to_conversation_response(
            conv,
            message_count=msg_counts.get(conv.id, 0),
            linked_task_count=task_counts.get(conv.id, 0),
        )

    @staticmethod
    async def update_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        payload: UpdateConversationRequest,
        metadata: ConversationMetadata | None = None,
    ) -> ConversationResponse:
        meta = metadata or ConversationMetadata()
        conv = await ConversationService._get_owned_conversation(
            db, user_id=user_id, conversation_id=conversation_id, for_update=True
        )

        changed_fields: list[str] = []
        if payload.title is not None and payload.title != conv.title:
            conv.title = payload.title
            changed_fields.append("title")
        if payload.status is not None and payload.status != conv.status:
            conv.status = payload.status
            changed_fields.append("status")
        if (
            payload.data_classification is not None
            and payload.data_classification.value != conv.data_classification
        ):
            conv.data_classification = payload.data_classification.value
            changed_fields.append("data_classification")
        if payload.metadata is not None:
            conv.metadata_json = dict(payload.metadata)
            changed_fields.append("metadata")

        conv.updated_at = datetime.now(UTC)

        await AuditService.record(
            db,
            "conversation.updated",
            user_id=user_id,
            resource_type="conversation",
            resource_id=conv.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "changed_fields": changed_fields,
                "status": conv.status,
                "data_classification": conv.data_classification,
            },
        )
        await db.commit()
        await db.refresh(conv)

        msg_counts, task_counts = await ConversationService._load_counts(
            db, user_id=user_id, conversation_ids=[conv.id]
        )
        return _to_conversation_response(
            conv,
            message_count=msg_counts.get(conv.id, 0),
            linked_task_count=task_counts.get(conv.id, 0),
        )

    @staticmethod
    async def delete_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        metadata: ConversationMetadata | None = None,
    ) -> DeleteConversationResponse:
        meta = metadata or ConversationMetadata()
        conv = await ConversationService._get_owned_conversation(
            db, user_id=user_id, conversation_id=conversation_id, for_update=True
        )

        # On PostgreSQL, rely strictly on native FK ON DELETE SET NULL / ON DELETE CASCADE.
        # On SQLite (which does not enable PRAGMA foreign_keys=ON in create_engine), apply
        # the equivalent referential actions explicitly inside the same transaction.
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "sqlite":
            await db.execute(
                sa.update(Task)
                .where(Task.conversation_id == conv.id, Task.user_id == user_id)
                .values(conversation_id=None)
            )
            await db.execute(
                sa.update(Memory)
                .where(
                    Memory.source_conversation_id == conv.id,
                    Memory.user_id == user_id,
                )
                .values(source_conversation_id=None)
            )
            await db.execute(
                sa.delete(ConversationMessage).where(
                    ConversationMessage.conversation_id == conv.id,
                    ConversationMessage.user_id == user_id,
                )
            )

        await db.delete(conv)
        await AuditService.record(
            db,
            "conversation.deleted",
            user_id=user_id,
            resource_type="conversation",
            resource_id=conversation_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await db.commit()
        return DeleteConversationResponse(deleted=True, conversation_id=conversation_id)

    @staticmethod
    async def list_messages(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        after_sequence: int | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> PaginatedConversationMessagesResponse:
        await ConversationService._get_owned_conversation(
            db, user_id=user_id, conversation_id=conversation_id
        )
        clamped_limit = max(1, min(limit, 200))
        clamped_offset = max(0, offset)

        filters = [
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.user_id == user_id,
        ]
        if after_sequence is not None:
            filters.append(ConversationMessage.sequence > after_sequence)

        total = int(
            await db.scalar(sa.select(sa.func.count(ConversationMessage.id)).where(*filters))
            or 0
        )
        rows = list(
            (
                await db.scalars(
                    sa.select(ConversationMessage)
                    .where(*filters)
                    .order_by(ConversationMessage.sequence.asc())
                    .limit(clamped_limit)
                    .offset(clamped_offset)
                )
            ).all()
        )
        return PaginatedConversationMessagesResponse(
            conversation_id=conversation_id,
            items=[_to_message_response(row) for row in rows],
            total=total,
            limit=clamped_limit,
            offset=clamped_offset,
        )

    @staticmethod
    async def append_message(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        payload: CreateConversationMessageRequest,
        metadata: ConversationMetadata | None = None,
    ) -> ConversationMessageResponse:
        meta = metadata or ConversationMetadata()
        conv = await ConversationService._get_owned_conversation(
            db, user_id=user_id, conversation_id=conversation_id, for_update=True
        )
        if conv.status == "archived":
            raise ConflictError(
                message="Cannot append messages to an archived conversation.",
                code="CONVERSATION_ARCHIVED",
            )

        if payload.linked_task_id is not None:
            owned_task_id = await db.scalar(
                sa.select(Task.id).where(
                    Task.id == payload.linked_task_id,
                    Task.user_id == user_id,
                )
            )
            if owned_task_id is None:
                raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")

        next_seq = int(
            await db.scalar(
                sa.select(
                    sa.func.coalesce(sa.func.max(ConversationMessage.sequence), 0) + 1
                ).where(ConversationMessage.conversation_id == conv.id)
            )
            or 1
        )
        now = datetime.now(UTC)
        msg = ConversationMessage(
            conversation_id=conv.id,
            user_id=user_id,
            sequence=next_seq,
            role=payload.role,
            content=payload.content,
            linked_task_id=payload.linked_task_id,
            metadata_json=dict(payload.metadata),
            created_at=now,
        )
        db.add(msg)
        conv.last_message_at = now
        conv.updated_at = now
        await db.flush()

        # Never log raw message content in audit metadata.
        await AuditService.record(
            db,
            "conversation.message_created",
            user_id=user_id,
            resource_type="conversation_message",
            resource_id=msg.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "conversation_id": str(conv.id),
                "sequence": msg.sequence,
                "role": msg.role,
                "has_linked_task": msg.linked_task_id is not None,
                "content_length": len(msg.content),
            },
        )
        await db.commit()
        await db.refresh(msg)
        return _to_message_response(msg)
