"""In-container isolated Python runner for python.execute, data.csv_analyze, and doc.generate."""

import base64
import contextlib
import hashlib
import html
import io
import json
import mimetypes
import os
from pathlib import Path
import re
import resource
import sys
import traceback
from typing import Any

WORKSPACE_DIR = Path("/workspace")
RESULT_PREFIX = "__ATLAS_SANDBOX_RESULT__="
_MAX_FILES = 10
_MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024
_MAX_TOTAL_ARTIFACT_BYTES = 5 * 1024 * 1024
_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _apply_resource_limits(payload: dict[str, Any]) -> None:
    cpu_seconds = int(payload.get("cpu_limit_seconds", 30))
    max_file_bytes = int(payload.get("max_file_bytes", _MAX_SINGLE_FILE_BYTES))
    with contextlib.suppress(OSError, ValueError):
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds))
    with contextlib.suppress(OSError, ValueError):
        resource.setrlimit(resource.RLIMIT_FSIZE, (max_file_bytes, max_file_bytes))


def _collect_workspace_artifacts() -> list[dict[str, Any]]:
    artifacts: list[dict[str, Any]] = []
    total_bytes = 0
    if not WORKSPACE_DIR.exists():
        return artifacts

    for entry in sorted(WORKSPACE_DIR.rglob("*")):
        if not entry.is_file() or entry.is_symlink():
            continue
        if len(artifacts) >= _MAX_FILES:
            break
        rel_name = entry.relative_to(WORKSPACE_DIR).as_posix()
        data = entry.read_bytes()
        if len(data) > _MAX_SINGLE_FILE_BYTES:
            continue
        if total_bytes + len(data) > _MAX_TOTAL_ARTIFACT_BYTES:
            break
        total_bytes += len(data)
        media_type, _ = mimetypes.guess_type(entry.name)
        artifacts.append(
            {
                "filename": rel_name,
                "media_type": media_type or "application/octet-stream",
                "sha256": hashlib.sha256(data).hexdigest(),
                "content_b64": base64.b64encode(data).decode("ascii"),
            }
        )
    return artifacts


def _run_python_execute(arguments: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    code = str(arguments.get("code", ""))
    stdin_text = str(arguments.get("stdin", ""))
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    old_stdin = sys.stdin
    exit_code = 0

    try:
        sys.stdin = io.StringIO(stdin_text)
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            compiled = compile(code, "<atlas_sandbox>", "exec")
            exec(compiled, {"__name__": "__main__"})
    except SystemExit as exc:
        exit_code = exc.code if isinstance(exc.code, int) else 1
    except Exception:
        exit_code = 1
        traceback.print_exc(file=stderr_buf)
    finally:
        sys.stdin = old_stdin

    artifacts = _collect_workspace_artifacts()
    return exit_code, {
        "exit_code": exit_code,
        "stdout": stdout_buf.getvalue(),
        "stderr": stderr_buf.getvalue(),
        "artifacts": [a["filename"] for a in artifacts],
        "_artifact_blobs": artifacts,
    }


def _run_csv_analyze(arguments: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    import matplotlib.pyplot as plt
    import numpy as np
    import pandas as pd

    csv_content = str(arguments.get("csv_content", ""))
    chart_column = arguments.get("chart_column")
    chart_title = arguments.get("chart_title")

    df = pd.read_csv(io.StringIO(csv_content))
    null_counts = {str(col): int(df[col].isna().sum()) for col in df.columns}
    numeric_summary: dict[str, dict[str, float | None]] = {}
    for col in df.select_dtypes(include=[np.number]).columns:
        series = df[col].dropna()
        if len(series) == 0:
            numeric_summary[str(col)] = {
                "count": 0.0,
                "mean": None,
                "min": None,
                "max": None,
                "std": None,
            }
        else:
            numeric_summary[str(col)] = {
                "count": float(len(series)),
                "mean": float(series.mean()),
                "min": float(series.min()),
                "max": float(series.max()),
                "std": float(series.std(ddof=0)),
            }

    if chart_column is not None:
        col_name = str(chart_column)
        if col_name not in df.columns:
            raise ValueError(f"Requested chart_column '{col_name}' does not exist in CSV.")
        os.makedirs("/tmp/matplotlib", exist_ok=True)
        fig, ax = plt.subplots(figsize=(6, 4))
        values = df[col_name].dropna()
        if pd.api.types.is_numeric_dtype(values):
            ax.hist(values, bins=min(20, max(1, len(values))))
        else:
            values.astype(str).value_counts().head(15).plot(kind="bar", ax=ax)
        ax.set_title(str(chart_title or f"Distribution of {col_name}"))
        fig.tight_layout()
        fig.savefig(WORKSPACE_DIR / "chart.png", dpi=120)
        plt.close(fig)

    artifacts = _collect_workspace_artifacts()
    return 0, {
        "row_count": int(df.shape[0]),
        "column_count": int(df.shape[1]),
        "columns": [str(c) for c in df.columns],
        "null_counts": null_counts,
        "numeric_summary": numeric_summary,
        "artifacts": [a["filename"] for a in artifacts],
        "_artifact_blobs": artifacts,
    }


def _sanitize_doc_filename(raw_name: str | None, fmt: str) -> str:
    ext_map = {"markdown": ".md", "html": ".html", "json": ".json"}
    expected_ext = ext_map[fmt]
    if not raw_name:
        return f"report{expected_ext}"
    base = os.path.basename(raw_name.strip())
    cleaned = _SAFE_FILENAME_RE.sub("_", base).strip("._")
    if not cleaned:
        cleaned = "report"
    if not cleaned.lower().endswith(expected_ext):
        cleaned = f"{cleaned}{expected_ext}"
    return cleaned


def _run_doc_generate(arguments: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    title = str(arguments["title"])
    fmt = str(arguments["format"])
    sections = list(arguments["sections"])
    filename = _sanitize_doc_filename(arguments.get("filename"), fmt)

    if fmt == "markdown":
        lines = [f"# {title}", ""]
        for sec in sections:
            lines.append(f"## {sec['heading']}")
            lines.append("")
            lines.append(str(sec["body"]))
            lines.append("")
        rendered = "\n".join(lines)
    elif fmt == "html":
        escaped_title = html.escape(title, quote=True)
        parts = [
            "<!doctype html>",
            "<html><head><meta charset=\"utf-8\">",
            f"<title>{escaped_title}</title></head><body>",
            f"<h1>{escaped_title}</h1>",
        ]
        for sec in sections:
            h = html.escape(str(sec["heading"]), quote=True)
            b = html.escape(str(sec["body"]), quote=True).replace("\n", "<br>")
            parts.append(f"<section><h2>{h}</h2><p>{b}</p></section>")
        parts.append("</body></html>")
        rendered = "\n".join(parts)
    elif fmt == "json":
        rendered = json.dumps(
            {
                "title": title,
                "sections": [
                    {"heading": str(s["heading"]), "body": str(s["body"])} for s in sections
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
    else:
        raise ValueError(f"Unsupported document format: {fmt}")

    target_path = WORKSPACE_DIR / filename
    data = rendered.encode("utf-8")
    target_path.write_bytes(data)
    artifacts = _collect_workspace_artifacts()
    return 0, {
        "filename": filename,
        "format": fmt,
        "size_bytes": len(data),
        "artifacts": [a["filename"] for a in artifacts],
        "_artifact_blobs": artifacts,
    }


def main() -> int:
    os.makedirs("/tmp/matplotlib", exist_ok=True)
    raw = sys.stdin.read()
    payload = json.loads(raw)
    _apply_resource_limits(payload)
    mode = payload.get("mode")
    arguments = payload.get("arguments", {})

    if mode == "python.execute":
        exit_code, result = _run_python_execute(arguments)
    elif mode == "data.csv_analyze":
        exit_code, result = _run_csv_analyze(arguments)
    elif mode == "doc.generate":
        exit_code, result = _run_doc_generate(arguments)
    else:
        raise ValueError(f"Unsupported sandbox mode: {mode}")

    sys.stdout.write(f"\n{RESULT_PREFIX}{json.dumps(result, ensure_ascii=False)}\n")
    sys.stdout.flush()
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
