"""Unit tests for M3-F sandbox driver, safety guards, tools, and python_runner sanitization."""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import sys
import types
import uuid
from pathlib import Path
from typing import Any

import pytest

from atlas.core.config import Settings
from atlas.core.errors import PolicyDeniedError, SandboxUnavailableError, ValidationError
from atlas.sandbox.docker_driver import (
    RESULT_MARKER,
    _extract_structured_result,
    build_docker_run_args,
)
from atlas.sandbox.driver import FakeSandboxDriver
from atlas.sandbox.models import SandboxArtifact, SandboxLimits, SandboxResult, SandboxSpec
from atlas.tools.base import ToolExecutionContext
from atlas.tools.catalog.sandbox_tools import (
    CsvAnalyzeTool,
    DocGenerateTool,
    PythonExecuteTool,
    TerminalExecuteTool,
)
from atlas.tools.enums import ExecutionTarget

_REPO_ROOT = Path(__file__).resolve().parents[4]
_PYTHON_RUNNER_PATH = _REPO_ROOT / "infra" / "sandbox" / "python_runner.py"


def _test_settings(**overrides: Any) -> Settings:
    return Settings(app_env="test", sandbox_driver="fake", **overrides)


def test_build_docker_run_args_enforces_hardening() -> None:
    exec_id = uuid.uuid4()
    spec = SandboxSpec(
        execution_id=exec_id,
        image="atlas-sandbox-python:m3",
        command=["python", "-I", "/opt/atlas/python_runner.py"],
        limits=SandboxLimits(cpus=0.5, memory_mb=256, pids_limit=64, tmpfs_mb=64),
    )
    args = build_docker_run_args(spec, "atlas-sbx-test")

    joined = " ".join(args)
    assert "--rm" in args
    assert "--init" in args
    assert "--read-only" in args
    assert "--user 65534:65534" in joined
    assert "--network none" in joined
    assert "--cap-drop ALL" in joined
    assert "--security-opt no-new-privileges:true" in joined
    assert "--pids-limit 64" in joined
    assert "--memory 256m" in joined
    assert "--memory-swap 256m" in joined
    assert "--cpus 0.5" in joined
    assert "/tmp:rw,noexec,nosuid,nodev,size=64m" in joined
    assert "/workspace:rw,noexec,nosuid,nodev,size=64m,uid=65534,gid=65534" in joined
    assert "atlas.managed=true" in joined
    assert f"atlas.execution_id={exec_id}" in joined

    # Explicitly assert zero host bind mounts or privileged flags
    assert "--volume" not in args
    assert "-v" not in args
    assert "--privileged" not in args
    assert "docker.sock" not in joined


def test_extract_structured_result_separates_artifacts_and_validates_sha256() -> None:
    valid_bytes = b"hello,csv\n1,2\n"
    bad_bytes = b"tampered"
    payload = {
        "exit_code": 0,
        "stdout": "user stdout",
        "stderr": "",
        "artifacts": ["report.csv"],
        "_artifact_blobs": [
            {
                "filename": "report.csv",
                "media_type": "text/csv",
                "sha256": hashlib.sha256(valid_bytes).hexdigest(),
                "content_b64": base64.b64encode(valid_bytes).decode("ascii"),
            },
            {
                "filename": "corrupt.bin",
                "media_type": "application/octet-stream",
                "sha256": "0" * 64,
                "content_b64": base64.b64encode(bad_bytes).decode("ascii"),
            },
        ],
    }
    raw_stdout = f"console log\n{RESULT_MARKER}{json.dumps(payload)}\n".encode()
    visible, structured, artifacts = _extract_structured_result(raw_stdout, max_artifact_bytes=1024)

    assert visible == b"console log"
    assert structured is not None
    assert "_artifact_blobs" not in structured
    assert len(artifacts) == 1
    assert artifacts[0].filename == "report.csv"
    assert artifacts[0].content_bytes == valid_bytes


@pytest.mark.asyncio
async def test_fake_sandbox_driver_rejected_outside_test_env() -> None:
    non_test_settings = Settings(app_env="development", sandbox_driver="docker")
    with pytest.raises(SandboxUnavailableError):
        FakeSandboxDriver(non_test_settings)

    # Even if a FakeSandboxDriver instance was constructed earlier, tool execution blocks it
    test_fake = FakeSandboxDriver(_test_settings())
    tool = PythonExecuteTool(driver=test_fake)
    ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=non_test_settings,
        resolved_target=ExecutionTarget.SANDBOX_PYTHON,
        timeout_seconds=10,
        max_output_bytes=8192,
    )

    with pytest.raises(SandboxUnavailableError):
        await tool.execute({"code": "print(1)"}, ctx)


@pytest.mark.asyncio
async def test_sandbox_tools_execute_with_fake_driver_and_enforce_targets() -> None:
    settings = _test_settings()
    chart_bytes = b"\x89PNG\r\n\x1a\n"

    def _handler(spec: SandboxSpec) -> SandboxResult:
        if spec.command[:2] == ["/bin/sh", "-c"]:
            return SandboxResult(exit_code=0, stdout="ok-shell\n", stderr="")

        stdin_obj = json.loads(spec.stdin_data.decode("utf-8"))
        mode = stdin_obj["mode"]
        if mode == "python.execute":
            return SandboxResult(
                exit_code=0,
                stdout="",
                stderr="",
                structured_result={
                    "exit_code": 0,
                    "stdout": "42\n",
                    "stderr": "",
                    "artifacts": [],
                },
            )
        if mode == "data.csv_analyze":
            return SandboxResult(
                exit_code=0,
                stdout="",
                stderr="",
                structured_result={
                    "row_count": 2,
                    "column_count": 1,
                    "columns": ["x"],
                    "null_counts": {"x": 0},
                    "numeric_summary": {
                        "x": {"count": 2.0, "mean": 1.5, "min": 1.0, "max": 2.0, "std": 0.5}
                    },
                    "artifacts": ["chart.png"],
                    "_artifact_blobs": "must_be_stripped_by_tool",
                },
                artifacts=[
                    SandboxArtifact(
                        filename="chart.png",
                        media_type="image/png",
                        content_bytes=chart_bytes,
                        sha256=hashlib.sha256(chart_bytes).hexdigest(),
                    )
                ],
            )
        return SandboxResult(
            exit_code=0,
            stdout="",
            stderr="",
            structured_result={
                "filename": "summary.html",
                "format": "html",
                "size_bytes": 128,
                "artifacts": ["summary.html"],
            },
            artifacts=[
                SandboxArtifact(
                    filename="summary.html",
                    media_type="text/html",
                    content_bytes=b"<h1>Summary</h1>",
                    sha256=hashlib.sha256(b"<h1>Summary</h1>").hexdigest(),
                )
            ],
        )

    driver = FakeSandboxDriver(settings, handler=_handler)
    py_tool = PythonExecuteTool(driver=driver)
    term_tool = TerminalExecuteTool(driver=driver)
    csv_tool = CsvAnalyzeTool(driver=driver)
    doc_tool = DocGenerateTool(driver=driver)

    py_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=settings,
        resolved_target=ExecutionTarget.SANDBOX_PYTHON,
        timeout_seconds=15,
        max_output_bytes=8192,
    )
    term_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=settings,
        resolved_target=ExecutionTarget.SANDBOX_TERMINAL,
        timeout_seconds=15,
        max_output_bytes=8192,
    )

    py_res = await py_tool.execute({"code": "print(42)"}, py_ctx)
    assert py_res.status == "completed"
    assert py_res.output == {"exit_code": 0, "stdout": "42\n", "stderr": "", "artifacts": []}

    csv_res = await csv_tool.execute({"csv_content": "x\n1\n2\n", "chart_column": "x"}, py_ctx)
    assert csv_res.status == "completed"
    assert "_artifact_blobs" not in csv_res.output
    assert len(csv_res.artifacts) == 1
    assert csv_res.artifacts[0].content_bytes == chart_bytes

    doc_res = await doc_tool.execute(
        {
            "title": "Summary",
            "format": "html",
            "sections": [{"heading": "Intro", "body": "Hello"}],
        },
        py_ctx,
    )
    assert doc_res.status == "completed"
    assert doc_res.output["filename"] == "summary.html"
    assert len(doc_res.artifacts) == 1

    term_res = await term_tool.execute({"command": "echo ok-shell"}, term_ctx)
    assert term_res.status == "completed"
    assert term_res.output == {"exit_code": 0, "stdout": "ok-shell\n", "stderr": ""}

    # Disallowed target must fail explicitly (no silent fallback)
    with pytest.raises(PolicyDeniedError):
        await py_tool.execute({"code": "print(1)"}, term_ctx)

    # Invalid input schema rejected before execution
    with pytest.raises(ValidationError):
        await py_tool.validate({"code": ""})


def test_python_runner_sanitizes_filenames_and_escapes_html(
    tmp_path: Path, monkeypatch: Any
) -> None:
    if "resource" not in sys.modules:
        fake_resource = types.SimpleNamespace(
            RLIMIT_CPU=0, RLIMIT_FSIZE=1, setrlimit=lambda *_: None
        )
        monkeypatch.setitem(sys.modules, "resource", fake_resource)

    spec = importlib.util.spec_from_file_location(
        "atlas_sandbox_python_runner", _PYTHON_RUNNER_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    monkeypatch.setattr(module, "WORKSPACE_DIR", tmp_path)

    # Path traversal and invalid filename characters must be stripped
    safe_name = module._sanitize_doc_filename("../../etc/evil <script>.md", "html")
    assert "/" not in safe_name and "\\" not in safe_name and ".." not in safe_name
    assert safe_name.endswith(".html")

    # HTML generation must escape untrusted XSS payloads
    exit_code, result = module._run_doc_generate(
        {
            "title": '<script>alert("xss")</script>',
            "format": "html",
            "filename": "../../badname",
            "sections": [{"heading": "<img onerror=alert(1)>", "body": "<script>evil()</script>"}],
        }
    )
    assert exit_code == 0
    written_file = tmp_path / result["filename"]
    html_text = written_file.read_text(encoding="utf-8")
    assert "<script>" not in html_text
    assert "&lt;script&gt;" in html_text
    assert "<img onerror=" not in html_text
    assert "&lt;img onerror=alert(1)&gt;" in html_text
