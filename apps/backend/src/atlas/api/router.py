"""API v1 router aggregation."""

from fastapi import APIRouter

from atlas.api.v1.admin import router as admin_router
from atlas.api.v1.agents import router as agents_router
from atlas.api.v1.approvals import router as approvals_router
from atlas.api.v1.auth import router as auth_router
from atlas.api.v1.conversations import router as conversations_router
from atlas.api.v1.dashboard import router as dashboard_router
from atlas.api.v1.devices import router as devices_router
from atlas.api.v1.executions import router as executions_router
from atlas.api.v1.health import router as health_router
from atlas.api.v1.knowledge import router as knowledge_router
from atlas.api.v1.memories import router as memories_router
from atlas.api.v1.tasks import router as tasks_router
from atlas.api.v1.tools import router as tools_router
from atlas.api.v1.users import router as users_router
from atlas.api.v1.ws_bridge import router as ws_bridge_router
from atlas.api.v1.ws_tasks import router as ws_tasks_router

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(health_router)
api_v1_router.include_router(auth_router)
api_v1_router.include_router(users_router)
api_v1_router.include_router(admin_router)
api_v1_router.include_router(agents_router)
api_v1_router.include_router(memories_router)
api_v1_router.include_router(knowledge_router)
api_v1_router.include_router(conversations_router)
api_v1_router.include_router(tasks_router)
api_v1_router.include_router(tools_router)
api_v1_router.include_router(executions_router)
api_v1_router.include_router(approvals_router)
api_v1_router.include_router(dashboard_router)
api_v1_router.include_router(devices_router)
api_v1_router.include_router(ws_bridge_router)
api_v1_router.include_router(ws_tasks_router)
