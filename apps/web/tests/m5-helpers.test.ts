import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatCountdown,
  formatDurationMs,
  isApprovalOverduePending,
  parseContentDispositionFilename,
  sanitizeDownloadFilename,
  truncateHash,
} from "../src/lib/format";
import { getStatusMeta, isHighOrCriticalRisk } from "../src/lib/status-maps";
import {
  getAvailableApprovalActions,
  getAvailableExecutionActions,
  getAvailableTaskActions,
} from "../src/lib/task-actions";

describe("format helpers", () => {
  it("sanitizes filenames and parses Content-Disposition safely", () => {
    expect(sanitizeDownloadFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeDownloadFilename('..\\evil:"name?.csv')).toBe("evil_name_.csv");
    expect(sanitizeDownloadFilename("...")).toBe("artifact.bin");
    expect(
      parseContentDispositionFilename(
        `attachment; filename*=UTF-8''report%20Q4.csv`,
      ),
    ).toBe("report Q4.csv");
  });

  it("formats durations, bytes, hashes, and countdowns", () => {
    expect(formatDurationMs(420)).toBe("420ms");
    expect(formatDurationMs(2345)).toBe("2.35s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(truncateHash("abcdef1234567890abcdef1234567890")).toBe("abcdef12…567890");

    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(formatCountdown("2026-12-19T11:59:59Z", now).isExpired).toBe(true);
    expect(formatCountdown("2026-12-19T12:01:30Z", now)).toMatchObject({
      label: "1m 30s",
      isExpired: false,
      isUrgent: true,
    });
    expect(isApprovalOverduePending("pending", "2026-12-19T11:59:59Z", now)).toBe(true);
    expect(isApprovalOverduePending("approved", "2026-12-19T11:59:59Z", now)).toBe(false);
  });
});

describe("status-maps and task-actions", () => {
  it("treats failed tasks as retryable rather than permanently terminal", () => {
    expect(getStatusMeta("failed", "task").isPermanentlyTerminal).toBe(false);
    expect(getStatusMeta("completed", "task").isPermanentlyTerminal).toBe(true);
    expect(isHighOrCriticalRisk("high")).toBe(true);
    expect(isHighOrCriticalRisk("critical")).toBe(true);
    expect(isHighOrCriticalRisk("medium")).toBe(false);
  });

  it("enforces D4 owner-only approve/reject while allowing SUPER_ADMIN pending cancel", () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    const pending = {
      user_id: "owner-1",
      status: "pending",
      expires_at: "2026-12-19T12:15:00Z",
    };

    const ownerHints = getAvailableApprovalActions(
      pending,
      "owner-1",
      ["approvals:decide:own"],
      now,
    );
    expect(ownerHints.canApprove).toBe(true);
    expect(ownerHints.canReject).toBe(true);
    expect(ownerHints.canCancel).toBe(true);

    const adminHints = getAvailableApprovalActions(
      pending,
      "super-admin-1",
      ["approvals:decide:own", "approvals:cancel:any"],
      now,
    );
    expect(adminHints.canApprove).toBe(false);
    expect(adminHints.canReject).toBe(false);
    expect(adminHints.canCancel).toBe(true);
    expect(adminHints.isReadOnlyForeign).toBe(true);

    const overdueHints = getAvailableApprovalActions(
      { ...pending, expires_at: "2026-12-19T11:59:00Z" },
      "owner-1",
      ["approvals:decide:own"],
      now,
    );
    expect(overdueHints.isOverduePending).toBe(true);
    expect(overdueHints.canApprove).toBe(false);
    expect(overdueHints.canReject).toBe(false);
  });

  it("enforces R6 task-managed execution retry block and F17 foreign artifact read-only", () => {
    const taskExec = getAvailableExecutionActions(
      { user_id: "u1", task_id: "t1", status: "failed" },
      "u1",
      ["tools:execute", "artifacts:read:own", "executions:cancel:own"],
    );
    expect(taskExec.isTaskManaged).toBe(true);
    expect(taskExec.canRetry).toBe(false);
    expect(taskExec.canDownloadArtifacts).toBe(true);

    const foreignExec = getAvailableExecutionActions(
      { user_id: "u1", task_id: null, status: "completed" },
      "admin-2",
      ["executions:read:any", "artifacts:read:own"],
    );
    expect(foreignExec.isReadOnlyForeign).toBe(true);
    expect(foreignExec.canDownloadArtifacts).toBe(false);

    const failedTask = getAvailableTaskActions(
      {
        user_id: "u1",
        status: "failed",
        retry_count: 0,
        max_retries: 2,
        replan_count: 0,
        max_replans: 2,
        current_plan_id: "p1",
      },
      "u1",
      ["tasks:update:own", "tasks:cancel:own", "tools:execute"],
    );
    expect(failedTask.canRetry).toBe(true);
    expect(failedTask.canRetryWithReplan).toBe(true);
  });
});
