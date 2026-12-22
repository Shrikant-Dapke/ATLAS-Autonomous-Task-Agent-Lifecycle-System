"""Live PostgreSQL 17 integration tests for conversation locking and FK referential actions."""

from __future__ import annotations

import asyncio
import uuid

import pytest
import sqlalchemy as sa

from atlas.auth.models import User
from atlas.conversations.models import Conversation, ConversationMessage
from atlas.conversations.schemas import (
    CreateConversationMessageRequest,
    CreateConversationRequest,
)
from atlas.conversations.service import ConversationService
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.memory.embedding import compute_content_hash
from atlas.memory.models import Memory
from atlas.tasks.models import Task
from atlas.tools.enums import DataClassification


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_postgres_concurrent_message_sequencing_and_fk_actions() -> None:
    settings = Settings()
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)
    user_id = uuid.uuid4()

    try:
        async with factory() as db:
            db.add(User(id=user_id, email=f"pg-conv-{user_id.hex[:8]}@example.com"))
            await db.commit()

        # 1) Create conversation A and fire 12 concurrent appends on separate sessions.
        async with factory() as db:
            conv_a = await ConversationService.create_conversation(
                db,
                user_id=user_id,
                payload=CreateConversationRequest(
                    title="Concurrency Test Thread",
                    data_classification=DataClassification.INTERNAL,
                ),
            )
            conv_b = await ConversationService.create_conversation(
                db,
                user_id=user_id,
                payload=CreateConversationRequest(
                    title="Task Delete FK Test Thread",
                    data_classification=DataClassification.INTERNAL,
                ),
            )

        async def _append_one(idx: int) -> int:
            async with factory() as sess:
                msg = await ConversationService.append_message(
                    sess,
                    user_id=user_id,
                    conversation_id=conv_a.id,
                    payload=CreateConversationMessageRequest(
                        role="user" if idx % 2 == 0 else "assistant",
                        content=f"Concurrent message #{idx}",
                    ),
                )
                return msg.sequence

        sequences = await asyncio.gather(*[_append_one(i) for i in range(12)])
        assert sorted(sequences) == list(range(1, 13))

        async with factory() as db:
            listed = await ConversationService.list_messages(
                db, user_id=user_id, conversation_id=conv_a.id, limit=50
            )
            assert listed.total == 12
            assert [m.sequence for m in listed.items] == list(range(1, 13))

            conv_row = await db.scalar(sa.select(Conversation).where(Conversation.id == conv_a.id))
            assert conv_row is not None
            assert conv_row.last_message_at is not None

        # 2) Verify real PostgreSQL FK ON DELETE SET NULL and ON DELETE CASCADE.
        task_a_id = uuid.uuid4()
        task_b_id = uuid.uuid4()
        memory_a_id = uuid.uuid4()
        async with factory() as db:
            db.add_all(
                [
                    Task(
                        id=task_a_id,
                        user_id=user_id,
                        conversation_id=conv_a.id,
                        title="Task A",
                        objective="Verify task survives conversation deletion",
                        status="created",
                    ),
                    Task(
                        id=task_b_id,
                        user_id=user_id,
                        conversation_id=conv_b.id,
                        title="Task B",
                        objective="Verify message survives task deletion",
                        status="created",
                    ),
                    Memory(
                        id=memory_a_id,
                        user_id=user_id,
                        memory_type="conversational",
                        status="active",
                        trust_level="verified",
                        data_classification="internal",
                        title="Linked Memory",
                        content="Survives conversation deletion with NULL source_conversation_id.",
                        content_hash=compute_content_hash(
                            "Linked Memory",
                            "Survives conversation deletion with NULL source_conversation_id.",
                        ),
                        source_type="conversation",
                        source_conversation_id=conv_a.id,
                        embedding_status="skipped_policy",
                    ),
                ]
            )
            await db.commit()

        async with factory() as db:
            msg_a = await ConversationService.append_message(
                db,
                user_id=user_id,
                conversation_id=conv_a.id,
                payload=CreateConversationMessageRequest(
                    role="assistant",
                    content="Linked to Task A",
                    linked_task_id=task_a_id,
                ),
            )
            msg_b = await ConversationService.append_message(
                db,
                user_id=user_id,
                conversation_id=conv_b.id,
                payload=CreateConversationMessageRequest(
                    role="assistant",
                    content="Linked to Task B",
                    linked_task_id=task_b_id,
                ),
            )

        # Delete Task B directly -> msg_b must survive with linked_task_id = NULL.
        async with factory() as db:
            await db.execute(sa.delete(Task).where(Task.id == task_b_id))
            await db.commit()

        async with factory() as db:
            msg_b_after = await db.scalar(
                sa.select(ConversationMessage).where(ConversationMessage.id == msg_b.id)
            )
            assert msg_b_after is not None
            assert msg_b_after.linked_task_id is None

        # Delete Conversation A via ConversationService (raw db.delete on PG17).
        async with factory() as db:
            await ConversationService.delete_conversation(
                db, user_id=user_id, conversation_id=conv_a.id
            )

        async with factory() as db:
            # Task A survives with conversation_id = NULL (fk_tasks_conversation_id).
            task_a_after = await db.scalar(sa.select(Task).where(Task.id == task_a_id))
            assert task_a_after is not None
            assert task_a_after.conversation_id is None

            # Memory A survives with source_conversation_id = NULL.
            memory_a_after = await db.scalar(sa.select(Memory).where(Memory.id == memory_a_id))
            assert memory_a_after is not None
            assert memory_a_after.source_conversation_id is None

            # Messages of Conversation A are CASCADE deleted.
            msg_a_after = await db.scalar(
                sa.select(ConversationMessage).where(ConversationMessage.id == msg_a.id)
            )
            assert msg_a_after is None
            remaining_a = await db.scalar(
                sa.select(sa.func.count(ConversationMessage.id)).where(
                    ConversationMessage.conversation_id == conv_a.id
                )
            )
            assert remaining_a == 0
    finally:
        async with factory() as db:
            await db.execute(sa.delete(User).where(User.id == user_id))
            await db.commit()
        await engine.dispose()
