// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AtlasApiError } from "../../src/lib/api-client";
import {
  ConfirmDialog,
  ErrorState,
  ExpiryCountdown,
  HashChip,
  TextOutputViewer,
} from "../../src/components/ui";

afterEach(() => {
  cleanup();
});

describe("Wave 0 UI primitives", () => {
  it("renders untrusted output strictly as escaped text and defaults collapsed (T12)", () => {
    const xssPayload = '<script>window.__xss=true</script><img src=x onerror="alert(1)">';
    const { container } = render(
      <TextOutputViewer content={xssPayload} title="Tool Output" />,
    );

    expect(screen.getByText(/May contain sensitive data/i)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText(xssPayload)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Show Tool Output/i }));
    expect(screen.getByText(xssPayload)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("handles ConfirmDialog Escape cancellation and confirm action", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open={true}
        title="Confirm High-Risk Approval"
        description="Verify tool and target."
        confirmLabel="Approve Action"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("shows ErrorState code, request ID, and Retry action", () => {
    const onRetry = vi.fn();
    render(
      <ErrorState
        error={new AtlasApiError(500, "INTERNAL_ERROR", "Boom", "req-42")}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Boom");
    expect(screen.getByRole("alert")).toHaveTextContent("Code: INTERNAL_ERROR");
    expect(screen.getByRole("alert")).toHaveTextContent("Request ID: req-42");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows overdue pending badge on ExpiryCountdown and expands HashChip", () => {
    const onExpire = vi.fn();
    render(
      <ExpiryCountdown
        expiresAt="2020-01-01T00:00:00Z"
        status="pending"
        onExpire={onExpire}
      />,
    );
    expect(screen.getByText("Expired (awaiting sweep)")).toBeInTheDocument();
    expect(onExpire).toHaveBeenCalled();

    const fullHash = "f".repeat(64);
    render(<HashChip hash={fullHash} label="Action Hash" />);
    const toggleBtn = screen.getByRole("button", { name: /ffffffff…ffffff/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("button", { name: fullHash })).toBeInTheDocument();
  });
});
