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
import { useAuth } from "@/lib/auth-context";
import { hasPermission } from "@/lib/validation";

const ALL_ROLES: RoleName[] = ["USER", "ADMIN", "SUPER_ADMIN"];

function AdminContent() {
  const { api, accessToken, profile } = useAuth();

  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");

  const [selectedUser, setSelectedUser] = useState<AdminUserDetail | null>(null);
  const [editRoles, setEditRoles] = useState<RoleName[]>([]);

  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canManageRoles = hasPermission(profile?.permissions, "users:manage_roles");
  const canUpdateStatus = hasPermission(profile?.permissions, "users:update_status");
  const canRevokeSessions = hasPermission(profile?.permissions, "users:revoke_sessions");
  const canDeleteUsers = hasPermission(profile?.permissions, "users:delete");
  const canReadRoles = hasPermission(profile?.permissions, "roles:read");
  const canReadAudit = hasPermission(profile?.permissions, "audit:read");

  const loadUsers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.adminListUsers(accessToken, {
        search: search.trim() || undefined,
        account_status: statusFilter || undefined,
        role: roleFilter || undefined,
        limit: 25,
        offset: 0,
      });
      setUsers(res.items);
      setUsersTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load users.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, api, roleFilter, search, statusFilter]);

  const loadRolesAndAudit = useCallback(async () => {
    if (!accessToken) return;
    try {
      if (canReadRoles) {
        const r = await api.adminListRoles(accessToken);
        setRoles(r);
      }
      if (canReadAudit) {
        const a = await api.adminListAuditLogs(accessToken, { limit: 20, offset: 0 });
        setAuditLogs(a.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load RBAC metadata.");
    }
  }, [accessToken, api, canReadAudit, canReadRoles]);

  useEffect(() => {
    void loadUsers();
    void loadRolesAndAudit();
  }, [loadRolesAndAudit, loadUsers]);

  const handleSelectUser = async (userId: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const detail = await api.adminGetUser(accessToken, userId);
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

  const handleStatusChange = async (
    userId: string,
    account_status: "active" | "deactivated" | "suspended",
  ) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const updated = await api.adminUpdateUserStatus(accessToken, userId, { account_status });
      setSelectedUser(updated);
      setNotice(`Updated user status to ${account_status}.`);
      await Promise.all([loadUsers(), loadRolesAndAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed.");
    }
  };

  const handleRoleToggle = (role: RoleName) => {
    setEditRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role],
    );
  };

  const handleSaveRoles = async () => {
    if (!accessToken || !selectedUser) return;
    if (editRoles.length === 0) {
      setError("Select at least one role.");
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const updated = await api.adminUpdateUserRoles(accessToken, selectedUser.id, {
        roles: editRoles,
      });
      setSelectedUser(updated);
      setEditRoles(updated.roles);
      setNotice("Updated user roles.");
      await Promise.all([loadUsers(), loadRolesAndAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Role update failed.");
    }
  };

  const handleRevokeUserSessions = async (userId: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.adminRevokeUserSessions(accessToken, userId);
      setNotice(res.message);
      await handleSelectUser(userId);
      await loadRolesAndAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Session revocation failed.");
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.adminDeleteUser(accessToken, userId);
      setNotice(res.message);
      setSelectedUser(null);
      await Promise.all([loadUsers(), loadRolesAndAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "User deletion failed.");
    }
  };

  return (
    <div className="space-y-8">
      {notice && (
        <p className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </p>
      )}
      {error && (
        <p className="rounded-lg border border-rose-700 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">
          {error}
        </p>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-white">Users ({usersTotal})</h2>
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search email or name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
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
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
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
              className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
            >
              Filter
            </button>
          </form>
        </div>

        {loading ? (
          <p className="text-xs text-slate-400">Loading users...</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-4">User</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Roles</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 pr-4">
                      <p className="font-medium text-white">{u.email}</p>
                      <p className="text-slate-400">{u.full_name || "No display name"}</p>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-200">
                        {u.account_status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <div className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <span
                            key={r}
                            className="rounded bg-cyan-500/10 px-2 py-0.5 text-cyan-300"
                          >
                            {r}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        onClick={() => void handleSelectUser(u.id)}
                        className="rounded border border-slate-700 px-2.5 py-1 text-slate-200 hover:bg-slate-800"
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

      {selectedUser && (
        <section className="rounded-xl border border-cyan-900/60 bg-slate-900/80 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-white">{selectedUser.email}</h3>
              <p className="text-xs text-slate-400">
                ID: {selectedUser.id} · Active sessions: {selectedUser.active_session_count} ·
                OAuth: {selectedUser.oauth_providers.join(", ") || "None"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedUser(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {canUpdateStatus && selectedUser.account_status !== "deleted" && (
              <>
                <button
                  type="button"
                  onClick={() => void handleStatusChange(selectedUser.id, "active")}
                  className="rounded border border-emerald-700 px-3 py-1 text-xs text-emerald-300 hover:bg-emerald-950"
                >
                  Activate
                </button>
                <button
                  type="button"
                  onClick={() => void handleStatusChange(selectedUser.id, "suspended")}
                  className="rounded border border-amber-700 px-3 py-1 text-xs text-amber-300 hover:bg-amber-950"
                >
                  Suspend
                </button>
                <button
                  type="button"
                  onClick={() => void handleStatusChange(selectedUser.id, "deactivated")}
                  className="rounded border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Deactivate
                </button>
              </>
            )}
            {canRevokeSessions && (
              <button
                type="button"
                onClick={() => void handleRevokeUserSessions(selectedUser.id)}
                className="rounded border border-cyan-700 px-3 py-1 text-xs text-cyan-300 hover:bg-cyan-950"
              >
                Revoke All Sessions
              </button>
            )}
            {canDeleteUsers && selectedUser.account_status !== "deleted" && (
              <button
                type="button"
                onClick={() => void handleDeleteUser(selectedUser.id)}
                className="rounded border border-rose-700 px-3 py-1 text-xs text-rose-300 hover:bg-rose-950"
              >
                Delete &amp; Anonymize
              </button>
            )}
          </div>

          {canManageRoles && selectedUser.account_status !== "deleted" && (
            <div className="border-t border-slate-800 pt-4 space-y-2">
              <p className="text-xs font-medium text-slate-300">Manage Roles (SUPER_ADMIN):</p>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                {ALL_ROLES.map((role) => (
                  <label key={role} className="flex items-center gap-1.5 text-slate-200">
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
                  onClick={() => void handleSaveRoles()}
                  className="rounded bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950"
                >
                  Save Roles
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {roles.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
          <h2 className="text-base font-semibold text-white">RBAC Roles &amp; Permissions Matrix</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {roles.map((r) => (
              <div
                key={r.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-cyan-300">{r.name}</span>
                  <span className="text-[11px] text-slate-400">
                    {r.permissions.length} perms
                  </span>
                </div>
                <p className="text-xs text-slate-400">{r.description}</p>
                <div className="flex flex-wrap gap-1 pt-1">
                  {r.permissions.map((p) => (
                    <code
                      key={p}
                      className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300"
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

      {auditLogs.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
          <h2 className="text-base font-semibold text-white">Recent System Audit Logs</h2>
          <div className="space-y-2">
            {auditLogs.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-4 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-100">{entry.action}</span>
                  <span className="ml-2 text-slate-400">
                    status: {entry.status} · ip: {entry.ip_address || "n/a"}
                  </span>
                </div>
                <span className="text-slate-500">
                  {new Date(entry.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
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
