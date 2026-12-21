"""Aggregate model imports for Alembic metadata discovery."""

from atlas.agents.models import Agent, AgentTool, AgentVersion
from atlas.approvals.models import Approval
from atlas.audit.models import AuditLog
from atlas.auth.models import (
    EmailVerificationToken,
    OAuthIdentity,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.autonomy.models import PolicyDecisionRecord
from atlas.bridge.models import Device, UserWorkspace
from atlas.conversations.models import Conversation, ConversationMessage
from atlas.db.base import Base
from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.models import Memory, TaskMemoryRetrieval
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.tasks.models import Task, TaskEvent, TaskPlan, TaskStep
from atlas.tools.models import ToolDefinitionRecord
from atlas.users.models import AccountSecurityEvent, UserCredential, UserPreference

__all__ = [
    "AccountSecurityEvent",
    "Agent",
    "AgentTool",
    "AgentVersion",
    "Approval",
    "AuditLog",
    "Base",
    "Conversation",
    "ConversationMessage",
    "Device",
    "DocumentChunk",
    "EmailVerificationToken",
    "Execution",
    "ExecutionArtifact",
    "KnowledgeDocument",
    "Memory",
    "OAuthIdentity",
    "PasswordResetToken",
    "Permission",
    "PolicyDecisionRecord",
    "Role",
    "RolePermission",
    "Task",
    "TaskEvent",
    "TaskMemoryRetrieval",
    "TaskPlan",
    "TaskStep",
    "ToolDefinitionRecord",
    "ToolInvocation",
    "User",
    "UserCredential",
    "UserPreference",
    "UserRole",
    "UserSession",
    "UserWorkspace",
]
