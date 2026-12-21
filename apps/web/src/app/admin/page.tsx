"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type {
  AdminUserDetail,
  AdminUserSummary,
  AuditLogEntry,
  RoleName,
  RoleSummary,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AccountSubNav, useToast } from "@/components/shell";
import { ConfirmDialog } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";
import { hasPermission } from "@/lib/validation";

const ALL_ROLES: RoleName[] = ["USER", "ADMIN", "SUPER_ADMIN"];

type PendingAdminAction =
  | { kind: "suspend"; user: AdminUserDetail }
  | { kind: "deactivate"; user: AdminUserDetail }
  | { kind: "revoke_sessions"; user: AdminUserDetail }
  | { kind: "delete"; user: AdminUserDetail };

function AdminContent() {
  const { api, accessToken, profile, authedRequest } = useAuth();
  const { pushToast } = useToast();

  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");

  const [selectedUser, setSelectedUser] = useState<AdminUserDetail | null>(
    null,
  );
  const [editRoles, setEditRoles] = useState<RoleName[]>([]);

  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [pendingAction, setPendingAction] =
    useState<PendingAdminAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canManageRoles = hasPermission(
    profile?.permissions,
    "users:manage_roles",
  );
  const canUpdateStatus = hasPermission(
    profile?.permissions,
    "users:update_status",
  );
  const canRevokeSessions = hasPermission(
    profile?.permissions,
    "users:revoke_sessions",
  );
  const canDeleteUsers = hasPermission(profile?.permissions, "users:delete");
  const canReadRoles = hasPermission(profile?.permissions, "roles:read");
  const canReadAudit = hasPermission(profile?.permissions, "audit:read");

  const loadUsers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authedRequest((token) =>
        api.adminListUsers(token, {
          search: search.trim() || undefined,
          account_status: statusFilter || undefined,
          role: roleFilter || undefined,
          limit: 25,
          offset: 0,
        }),
      );
      setUsers(res.items);
      setUsersTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load users.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, api, authedRequest, roleFilter, search, statusFilter]);

  const loadRolesAndAudit = useCallback(async () => {
    if (!accessToken) return;
    try {
      if (canReadRoles) {
        const r = await authedRequest((token) => api.adminListRoles(token));
        setRoles(r);
      }
      if (canReadAudit) {
        const a = await authedRequest((token) =>
          api.adminListAuditLogs(token, { limit: 20, offset: 0 }),
        );
        setAuditLogs(a.items);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load RBAC metadata.",
      );
    }
  }, [accessToken, api, authedRequest, canReadAudit, canReadRoles]);

  useEffect(() => {
    void loadUsers();
    void loadRolesAndAudit();
  }, [loadRolesAndAudit, loadUsers]);

  const handleSelectUser = async (userId: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const detail = await authedRequest((token) =>
        api.adminGetUser(token, userId),
      );
      setSelectedUser(detail);
      setEditRoles(detail.roles);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect user.");
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void loadUsers();
  };

  const handleActivate = async (userId: string) => {
    if (!accessToken || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await authedRequest((token) =>
        api.adminUpdateUserStatus(token, userId, { account_status: "active" }),
      );
      setSelectedUser(updated);
      setNotice("Updated user status to active.");
      pushToast({ tone: "success", title: "User activated" });
      await Promise.all([loadUsers(), loadRolesAndAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmPendingAction = async () => {
    if (!accessToken || !pendingAction || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    const { kind, user } = pendingAction;
    try {
      if (kind === "suspend" || kind === "deactivate") {
        const nextStatus = kind === "suspend" ? "suspended" : "deactivated";
        const updated = await authedRequest((token) =>
          api.adminUpdateUserStatus(token, user.id, {
            account_status: nextStatus,
          }),
        );
        setSelectedUser(updated);
        setNotice(`Updated user status to ${nextStatus}.`);
        pushToast({ tone: "success", title: `User ${nextStatus}` });
        await Promise.all([loadUsers(), loadRolesAndAudit()]);
      } else if (kind === "revoke_sessions") {
        const res = await authedRequest((token) =>
          api.adminRevokeUserSessions(token, user.id),
        );
        setNotice(res.message);
        pushToast({ tone: "success", title: "Sessions revoked" });
        await handleSelectUser(user.id);
        await loadRolesAndAudit();
      } else {
        const res = await authedRequest((token) =>
          api.adminDeleteUser(token, user.id),
        );
        setNotice(res.message);
        pushToast({ tone: "success", title: "User deleted & anonymized" });
        setSelectedUser(null);
        await Promise.all([loadUsers(), loadRolesAndAudit()]);
      }
      setPendingAction(null);
    } catch (err) {
      setPendingAction(null);
      setError(err instanceof Error ? err.message : "Admin operation failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleRoleToggle = (role: RoleName) => {
    setEditRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role],
    );
  };

  const handleSaveRoles = async () => {
    if (!accessToken || !selectedUser || actionBusy) return;
    if (editRoles.length === 0) {
      setError("Select at least one role.");
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await authedRequest((token) =>
        api.adminUpdateUserRoles(token, selectedUser.id, { roles: editRoles }),
      );
      setSelectedUser(updated);
      setEditRoles(updated.roles);
      setNotice("Updated user roles.");
      pushToast({ tone: "success", title: "User roles updated" });
      await Promise.all([loadUsers(), loadRolesAndAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Role update failed.");
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <AccountSubNav />

      {notice && (
        <p
          role="status"
          className="rounded-xl border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-4 py-3 text-xs text-[var(--atlas-status-ok)]"
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-4 py-3 text-xs text-[var(--atlas-status-danger)]"
        >
          {error}
        </p>
      )}

      {/* Users Table */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            Users ({usersTotal})
          </h2>
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search email or name"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)]"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="deactivated">Deactivated</option>
              <option value="suspended">Suspended</option>
              <option value="pending_deletion">Pending Deletion</option>
              <option value="deleted">Deleted</option>
            </select>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
            >
              <option value="">All roles</option>
              {ALL_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950"
            >
              Filter
            </button>
          </form>
        </div>

        {loading ? (
          <p className="text-xs text-[var(--atlas-text-muted)]">
            Loading users...
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--atlas-border-subtle)] text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  <th className="py-2.5 pr-4 font-medium">User</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Roles</th>
                  <th className="py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-[var(--atlas-text-primary)]">
                        {u.email}
                      </p>
                      <p className="text-[var(--atlas-text-muted)]">
                        {u.full_name || "No display name"}
                      </p>
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${
                          u.account_status === "active"
                            ? TONE_BADGE_CLASSES.success
                            : u.account_status === "suspended" ||
                                u.account_status === "deleted"
                              ? TONE_BADGE_CLASSES.danger
                              : TONE_BADGE_CLASSES.neutral
                        }`}
                      >
                        {u.account_status}
                      </span>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <span
                            key={r}
                            className="rounded-md border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--atlas-accent-primary)]"
                          >
                            {r}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleSelectUser(u.id)}
                        className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Selected User Inspector */}
      {selectedUser && (
        <section className="rounded-2xl border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h3 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                {selectedUser.email}
              </h3>
              <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                ID: {selectedUser.id} &middot; Active sessions:{" "}
                {selectedUser.active_session_count} &middot; OAuth:{" "}
                {selectedUser.oauth_providers.join(", ") || "None"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedUser(null)}
              className="text-xs text-[var(--atlas-text-muted)] hover:text-[var(--atlas-text-primary)]"
            >
              Close
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {canUpdateStatus && selectedUser.account_status !== "deleted" && (
              <>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleActivate(selectedUser.id)}
                  className="rounded-lg border border-[var(--atlas-status-ok)]/45 bg-[var(--atlas-status-ok-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-ok)]"
                >
                  Activate
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    setPendingAction({ kind: "suspend", user: selectedUser })
                  }
                  className="rounded-lg border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-warn)]"
                >
                  Suspend
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    setPendingAction({
                      kind: "deactivate",
                      user: selectedUser,
                    })
                  }
                  className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)]"
                >
                  Deactivate
                </button>
              </>
            )}
            {canRevokeSessions && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  setPendingAction({
                    kind: "revoke_sessions",
                    user: selectedUser,
                  })
                }
                className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)]"
              >
                Revoke All Sessions
              </button>
            )}
            {canDeleteUsers && selectedUser.account_status !== "deleted" && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  setPendingAction({ kind: "delete", user: selectedUser })
                }
                className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-danger)]"
              >
                Delete &amp; Anonymize
              </button>
            )}
          </div>

          {canManageRoles && selectedUser.account_status !== "deleted" && (
            <div className="space-y-2 border-t border-[var(--atlas-border-subtle)] pt-4">
              <p className="text-xs font-medium text-[var(--atlas-text-secondary)]">
                Manage Roles (SUPER_ADMIN):
              </p>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                {ALL_ROLES.map((role) => (
                  <label
                    key={role}
                    className="flex cursor-pointer items-center gap-1.5 text-[var(--atlas-text-primary)]"
                  >
                    <input
                      type="checkbox"
                      checked={editRoles.includes(role)}
                      onChange={() => handleRoleToggle(role)}
                    />
                    {role}
                  </label>
                ))}
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleSaveRoles()}
                  className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1 text-xs font-semibold text-slate-950"
                >
                  Save Roles
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* RBAC Matrix — strictly inside users:list Admin Console */}
      {roles.length > 0 && (
        <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            RBAC Roles &amp; Permissions Matrix
          </h2>
          <div className="grid gap-4 md:grid-cols-3">
            {roles.map((r) => (
              <div
                key={r.id}
                className="space-y-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-[var(--atlas-accent-primary)]">
                    {r.name}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                    {r.permissions.length} perms
                  </span>
                </div>
                <p className="text-xs text-[var(--atlas-text-secondary)]">
                  {r.description}
                </p>
                <div className="flex flex-wrap gap-1 pt-1">
                  {r.permissions.map((p) => (
                    <code
                      key={p}
                      className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]"
                    >
                      {p}
                    </code>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Audit Logs */}
      {auditLogs.length > 0 && (
        <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-3">
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            Recent System Audit Logs
          </h2>
          <ul className="space-y-2">
            {auditLogs.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-2.5 text-xs"
              >
                <div>
                  <span className="font-medium text-[var(--atlas-text-primary)]">
                    {entry.action}
                  </span>
                  <span className="ml-2 font-mono text-[11px] text-[var(--atlas-text-muted)]">
                    status: {entry.status} &middot; ip:{" "}
                    {entry.ip_address || "n/a"}
                  </span>
                </div>
                <time
                  dateTime={entry.created_at}
                  className="tabular-nums text-[11px] text-[var(--atlas-text-muted)]"
                >
                  {formatDateTime(entry.created_at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ConfirmDialog
        open={pendingAction !== null}
        title={
          pendingAction?.kind === "delete"
            ? "Delete & Anonymize User"
            : pendingAction?.kind === "suspend"
              ? "Suspend User Account"
              : pendingAction?.kind === "deactivate"
                ? "Deactivate User Account"
                : "Revoke All User Sessions"
        }
        description={
          pendingAction?.kind === "delete"
            ? `Permanently delete and anonymize ${pendingAction.user.email}? This action cannot be undone.`
            : pendingAction?.kind === "suspend"
              ? `Suspend ${pendingAction.user.email} and block sign-in until reactivated?`
              : pendingAction?.kind === "deactivate"
                ? `Deactivate ${pendingAction.user.email} and revoke active sessions?`
                : `Revoke every active session for ${pendingAction?.user.email ?? "this user"}?`
        }
        confirmLabel={
          pendingAction?.kind === "delete"
            ? "Confirm Delete & Anonymize"
            : pendingAction?.kind === "suspend"
              ? "Confirm Suspend"
              : pendingAction?.kind === "deactivate"
                ? "Confirm Deactivate"
                : "Confirm Revoke All"
        }
        tone={
          pendingAction?.kind === "delete" ? "danger" : "warning"
        }
        isSubmitting={actionBusy}
        onCancel={() => {
          if (!actionBusy) setPendingAction(null);
        }}
        onConfirm={() => void handleConfirmPendingAction()}
      />
    </div>
  );
}

export default function AdminPage() {
  return (
    <AppShell
      title="Administration Console"
      subtitle="RBAC-enforced user management, role permissions, and security audit trail."
    >
      <ProtectedRoute requiredPermission="users:list">
        <AdminContent />
      </ProtectedRoute>
    </AppShell>
  );
}
