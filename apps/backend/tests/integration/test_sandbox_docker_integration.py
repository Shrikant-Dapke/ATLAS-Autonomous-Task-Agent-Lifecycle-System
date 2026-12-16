"""Live Docker Desktop kernel-isolation integration tests for M3-F."""

from __future__ import annotations

import asyncio
import shutil
import subprocess
import uuid

import pytest

from atlas.core.config import Settings
from atlas.core.errors import ExecutionTimeoutError, SandboxUnavailableError
from atlas.sandbox.docker_driver import DockerSandboxDriver
from atlas.sandbox.models import SandboxLimits, SandboxSpec
from atlas.tools.base import ToolExecutionContext
from atlas.tools.catalog.sandbox_tools import (
    CsvAnalyzeTool,
    DocGenerateTool,
    PythonExecuteTool,
    TerminalExecuteTool,
)
from atlas.tools.enums import ExecutionTarget

pytestmark = pytest.mark.integration


def _require_docker_daemon() -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker CLI is not installed on this host.")
    probe = subprocess.run(["docker", "info"], capture_output=True, text=True, timeout=10)
    if probe.returncode != 0:
        pytest.skip(f"Docker daemon is unavailable: {probe.stderr.strip()}")


def _select_live_alpine_image(driver_settings: Settings) -> str:
    """Use built terminal sandbox image if available, else locally cached redis:7-alpine."""
    for candidate in (driver_settings.sandbox_terminal_image, "redis:7-alpine"):
        check = subprocess.run(
            ["docker", "image", "inspect", candidate],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if check.returncode == 0:
            return candidate
    pytest.skip("Neither atlas-sandbox-terminal:m3 nor cached redis:7-alpine image is present.")
    raise AssertionError("unreachable")


def _managed_container_count() -> int:
    out = subprocess.run(
        ["docker", "ps", "-aq", "--filter", "label=atlas.managed=true"],
        capture_output=True,
        text=True,
        timeout=10,
        check=True,
    )
    lines = [line.strip() for line in out.stdout.splitlines() if line.strip()]
    return len(lines)


@pytest.mark.asyncio
async def test_live_docker_kernel_isolation_and_timeout_cleanup() -> None:
    _require_docker_daemon()
    settings = Settings(app_env="development", sandbox_driver="docker")
    image = _select_live_alpine_image(settings)
    driver = DockerSandboxDriver(settings)

    # 1. Non-root UID 65534, read-only rootfs, writable+noexec /workspace, network=none, pids=64
    probe_script = (
        "echo uid=$(id -u); "
        "if touch /etc/atlas_ro_test 2>/dev/null; then echo ro=FAIL; else echo ro=OK; fi; "
        "echo ok > /workspace/hello.txt; "
        "printf '#!/bin/sh\\necho bad\\n' > /workspace/noexec.sh; "
        "chmod +x /workspace/noexec.sh; "
        "if /workspace/noexec.sh 2>/dev/null; then echo noexec=FAIL; else echo noexec=OK; fi; "
        "echo pids=$(cat /sys/fs/cgroup/pids.max 2>/dev/null || echo unknown); "
        "echo ifaces=$(grep -c ':' /proc/net/dev || echo 0)"
    )
    spec = SandboxSpec(
        execution_id=uuid.uuid4(),
        image=image,
        command=["/bin/sh", "-c", probe_script],
        limits=SandboxLimits(
            cpus=0.5,
            memory_mb=128,
            pids_limit=64,
            tmpfs_mb=32,
            timeout_seconds=15,
        ),
    )
    res = await driver.run(spec)
    assert res.exit_code == 0, f"Unexpected stderr: {res.stderr}"
    assert "uid=65534" in res.stdout
    assert "ro=OK" in res.stdout
    assert "noexec=OK" in res.stdout
    assert "pids=64" in res.stdout
    # With --network none, only loopback interface (`lo`) exists in /proc/net/dev
    assert "ifaces=1" in res.stdout

    # 2. Missing image must fail explicitly with SandboxUnavailableError (never pull or fake)
    missing_spec = SandboxSpec(
        execution_id=uuid.uuid4(),
        image="atlas-nonexistent-sandbox-image:missing",
        command=["/bin/sh", "-c", "echo hi"],
        limits=SandboxLimits(timeout_seconds=10),
    )
    with pytest.raises(SandboxUnavailableError):
        await driver.run(missing_spec)

    # 3. Timeout enforcement must kill/remove container leaving 0 atlas.managed containers
    before_count = _managed_container_count()
    timeout_spec = SandboxSpec(
        execution_id=uuid.uuid4(),
        image=image,
        command=["/bin/sh", "-c", "sleep 30"],
        limits=SandboxLimits(timeout_seconds=1),
    )
    with pytest.raises(ExecutionTimeoutError):
        await driver.run(timeout_spec)

    # Give Docker daemon brief moment to finalize async --rm teardown if needed
    await asyncio.sleep(0.3)
    assert _managed_container_count() == before_count == 0


@pytest.mark.asyncio
async def test_live_custom_sandbox_images_end_to_end() -> None:
    _require_docker_daemon()
    settings = Settings(app_env="development", sandbox_driver="docker")
    driver = DockerSandboxDriver(settings)
    assert await driver.image_exists(settings.sandbox_python_image), (
        f"Missing custom image {settings.sandbox_python_image}"
    )
    assert await driver.image_exists(settings.sandbox_terminal_image), (
        f"Missing custom image {settings.sandbox_terminal_image}"
    )

    py_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=settings,
        resolved_target=ExecutionTarget.SANDBOX_PYTHON,
        timeout_seconds=20,
        max_output_bytes=65536,
    )
    term_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=settings,
        resolved_target=ExecutionTarget.SANDBOX_TERMINAL,
        timeout_seconds=20,
        max_output_bytes=65536,
    )

    py_probe = (
        "import os, socket, sys\n"
        "uid = os.getuid()\n"
        "isolated = sys.flags.isolated\n"
        "try:\n"
        "    open('/etc/atlas_ro_probe', 'w').write('x')\n"
        "    ro = 'FAIL'\n"
        "except OSError:\n"
        "    ro = 'OK'\n"
        "try:\n"
        "    socket.create_connection(('1.1.1.1', 80), timeout=1)\n"
        "    net = 'FAIL'\n"
        "except OSError:\n"
        "    net = 'OK'\n"
        "print(f'{uid}:{isolated}:{ro}:{net}')\n"
    )
    py_out = await PythonExecuteTool(driver=driver).execute({"code": py_probe}, py_ctx)
    assert py_out.status == "completed", f"Python stderr: {py_out.output}"
    assert py_out.output["stdout"].strip() == "65534:1:OK:OK"

    csv_out = await CsvAnalyzeTool(driver=driver).execute(
        {"csv_content": "val\n10\n20\n", "chart_column": "val"},
        py_ctx,
    )
    assert csv_out.status == "completed"
    assert csv_out.output["row_count"] == 2
    assert csv_out.output["numeric_summary"]["val"]["mean"] == 15.0
    assert len(csv_out.artifacts) == 1
    assert csv_out.artifacts[0].filename == "chart.png"

    doc_out = await DocGenerateTool(driver=driver).execute(
        {
            "title": "Test Report <script>x</script>",
            "format": "html",
            "sections": [{"heading": "A", "body": "B"}],
        },
        py_ctx,
    )
    assert doc_out.status == "completed"
    assert len(doc_out.artifacts) == 1
    assert b"<script>" not in doc_out.artifacts[0].content_bytes

    term_out = await TerminalExecuteTool(driver=driver).execute(
        {
            "command": (
                "echo uid=$(id -u); "
                "jq -n '{ok:true}' | jq -r '.ok'; "
                "if touch /etc/ro_check 2>/dev/null; then echo ro=FAIL; else echo ro=OK; fi; "
                "echo ifaces=$(grep -c ':' /proc/net/dev)"
            )
        },
        term_ctx,
    )
    assert term_out.status == "completed"
    assert "uid=65534" in term_out.output["stdout"]
    assert "true" in term_out.output["stdout"]
    assert "ro=OK" in term_out.output["stdout"]
    assert "ifaces=1" in term_out.output["stdout"]

    # Python container timeout cleanup leaves 0 atlas.managed containers
    before_count = _managed_container_count()
    timeout_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=settings,
        resolved_target=ExecutionTarget.SANDBOX_PYTHON,
        timeout_seconds=1,
        max_output_bytes=65536,
    )
    with pytest.raises(ExecutionTimeoutError):
        await PythonExecuteTool(driver=driver).execute(
            {"code": "import time; time.sleep(30)"},
            timeout_ctx,
        )
    await asyncio.sleep(0.3)
    assert _managed_container_count() == before_count == 0
