"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  KeyRound,
  LockKeyhole,
  Power,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { LoadingState, useToastState } from "@/components/toast";

type RoleOption = { key: string; name: string };
type PermissionOption = { key: string; description: string };
type UserRow = {
  id: string;
  fullName: string;
  email: string;
  isActive: boolean;
  activatedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  roles: { role: RoleOption }[];
  permissions: string[];
};

const pageSize = 10;
const EMPTY_FORM = { fullName: "", email: "", roleKey: "REQUESTOR", password: "", permissions: [] as string[] };

export function UsersManager() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [availablePermissions, setAvailablePermissions] = useState<PermissionOption[]>([]);
  const [canManagePermissions, setCanManagePermissions] = useState(false);
  const [currentUserId, setCurrentUserId] = useState("");
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [roleFilter, setRoleFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useToastState("error");
  const [notice, setNotice] = useToastState("success");
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [rolesFor, setRolesFor] = useState<UserRow | null>(null);
  const [roleDraft, setRoleDraft] = useState<string[]>([]);
  const [permissionsFor, setPermissionsFor] = useState<UserRow | null>(null);
  const [permissionDraft, setPermissionDraft] = useState<string[]>([]);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useToastState("error");
  const [confirm, confirmDialog] = useConfirm();

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), status, search, role: roleFilter });
    try {
      const response = await fetch(`/api/users?${params}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to load users.");
      setUsers(result.users);
      setRoles(result.roles);
      setAvailablePermissions(result.availablePermissions ?? []);
      setCanManagePermissions(Boolean(result.canManagePermissions));
      setCurrentUserId(result.currentUserId);
      setTotal(result.total);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load users.");
    } finally {
      setLoading(false);
    }
  }, [page, roleFilter, search, status, setError]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadUsers(); }, search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [loadUsers, search]);

  async function updateUser(id: string, url: string, body: object, success: string) {
    setNotice("");
    setError("");
    try {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to update user.");
      setNotice(success);
      await loadUsers();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update user.");
      return false;
    }
  }

  async function saveRoles() {
    if (!rolesFor || !roleDraft.length || busy) { if (!roleDraft.length) setError("Select at least one role."); return; }
    const confirmed = await confirm({ title: `Update ${rolesFor.fullName}'s roles?`, message: <p>Roles after this change: <strong>{roles.filter((role) => roleDraft.includes(role.key)).map((role) => role.name).join(", ")}</strong>. This changes their access.</p>, confirmLabel: "Update roles" });
    if (!confirmed) return;
    setBusy(true);
    try {
      const saved = await updateUser(rolesFor.id, `/api/users/${rolesFor.id}/role`, { roleKeys: roleDraft }, `${rolesFor.fullName}'s roles updated.`);
      if (saved) setRolesFor(null);
    } finally { setBusy(false); }
  }

  async function toggleStatus(user: UserRow) {
    if (user.isActive) {
      const confirmed = await confirm({
        title: `Deactivate ${user.fullName}?`,
        message: <p>They will be signed out everywhere and will not be able to sign in until the account is activated again.</p>,
        confirmLabel: "Deactivate",
        danger: true,
      });
      if (!confirmed) return;
    }
    await updateUser(user.id, `/api/users/${user.id}/status`, { isActive: !user.isActive }, `${user.fullName}'s account ${user.isActive ? "deactivated" : "activated"}.`);
  }

  async function createEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to create the employee.");
      setNotice(result.message);
      setForm(EMPTY_FORM);
      setCreateOpen(false);
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create the employee.");
    } finally {
      setBusy(false);
    }
  }

  function toggle(list: string[], key: string): string[] {
    return list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
  }

  async function savePermissions() {
    if (!permissionsFor) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/users/${permissionsFor.id}/permissions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissions: permissionDraft }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to update permissions.");
      setNotice(`${permissionsFor.fullName}'s access updated.`);
      setPermissionsFor(null);
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update permissions.");
    } finally {
      setBusy(false);
    }
  }

  function openReset(user: UserRow) {
    setResetFor(user);
    setResetPassword("");
    setResetError("");
    setNotice("");
  }

  async function submitReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetFor) return;
    setBusy(true);
    setResetError("");
    try {
      const response = await fetch(`/api/users/${resetFor.id}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: resetPassword }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to reset the password.");
      setNotice(result.message);
      setResetFor(null);
      setResetPassword("");
    } catch (reason) {
      setResetError(reason instanceof Error ? reason.message : "Unable to reset the password.");
    } finally {
      setBusy(false);
    }
  }

  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <>
      {confirmDialog}
      <div className="user-toolbar">
        <div className="user-filters">
          <div className="search-field">
            <Search size={17} />
            <input aria-label="Search users" placeholder="Search name or email" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            {search && <button aria-label="Clear search" onClick={() => setSearch("")}><X size={15} /></button>}
          </div>
          <select aria-label="Filter by status" className="select-input" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Deactivated</option>
          </select>
          <select aria-label="Filter by role" className="select-input" value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value); setPage(1); }}>
            <option value="">All roles</option>
            {roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}
          </select>
        </div>
        <button className="button button-primary" onClick={() => { setForm(EMPTY_FORM); setCreateOpen(true); setNotice(""); }}>
          <CirclePlus size={17} /> Create employee
        </button>
      </div>

      {error && <div className="inline-alert inline-alert-error" role="alert">{error}<button onClick={() => setError("")}><X size={16} /></button></div>}
      {notice && <div className="inline-alert inline-alert-success" role="status"><span>{notice}</span><button aria-label="Dismiss message" onClick={() => setNotice("")}><X size={16} /></button></div>}

      <section className="panel users-table-panel">
        <div className="table-responsive">
          <table className="users-table">
            <thead>
              <tr><th>EMPLOYEE</th><th>ROLE</th><th>ACCOUNT STATUS</th><th>CREATED</th><th>LAST LOGIN</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td className="table-empty" colSpan={6}><LoadingState label="Loading user accounts…" /></td></tr>
              ) : users.length === 0 ? (
                <tr><td className="table-empty" colSpan={6}><span className="empty-icon"><UserRound size={21} /></span><strong>No users found</strong><span>Try adjusting your search or filters.</span></td></tr>
              ) : users.map((user) => {
                const accountStatus = user.isActive ? "Active" : "Deactivated";
                return (
                  <tr key={user.id}>
                    <td><div className="employee-cell"><span className="employee-avatar">{user.fullName.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}</span><span><strong>{user.fullName}</strong><small>{user.email}</small>{user.permissions.length > 0 && <small className="employee-perms">{user.permissions.join(" · ")}</small>}</span></div></td>
                    <td>
                      <button className="button button-secondary" type="button" disabled={!canManagePermissions || user.id === currentUserId} onClick={() => { setError(""); setRolesFor(user); setRoleDraft(user.roles.map(({ role }) => role.key)); }} aria-label={`Manage roles for ${user.fullName}`}>
                        {user.roles.map(({ role }) => role.name).join(", ") || "No role"}
                      </button>
                    </td>
                    <td><span className={`status-pill status-${accountStatus === "Active" ? "active" : "inactive"}`}><span />{accountStatus}</span></td>
                    <td className="date-cell">{formatDate(user.createdAt)}</td>
                    <td className="date-cell">{user.lastLoginAt ? formatDate(user.lastLoginAt) : <span className="muted-value">—</span>}</td>
                    <td className="row-action-cell">
                      {canManagePermissions && (
                        <button
                          className="row-action"
                          aria-label={`Manage access for ${user.fullName}`}
                          title="Manage additional access"
                          disabled={user.id === currentUserId}
                          onClick={() => { setPermissionsFor(user); setPermissionDraft(user.permissions); }}
                        >
                          <KeyRound size={16} />
                        </button>
                      )}
                      <button
                        className="row-action"
                        aria-label={`Reset password for ${user.fullName}`}
                        title="Reset password"
                        disabled={user.id === currentUserId}
                        onClick={() => openReset(user)}
                      >
                        <LockKeyhole size={16} />
                      </button>
                      <button
                        className="row-action"
                        aria-label={`${user.isActive ? "Deactivate" : "Activate"} ${user.fullName}`}
                        title={user.isActive ? "Deactivate account" : "Activate account"}
                        disabled={user.id === currentUserId}
                        onClick={() => void toggleStatus(user)}
                      >
                        <Power size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="table-footer">
          <span>Showing <strong>{start}–{end}</strong> of <strong>{total}</strong> employees</span>
          <div className="pagination">
            <button aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button>
            <span>Page <strong>{page}</strong> of <strong>{pages}</strong></span>
            <button aria-label="Next page" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button>
          </div>
        </div>
      </section>

      {createOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCreateOpen(false); }}>
          <section aria-labelledby="create-title" aria-modal="true" className="modal-panel" role="dialog">
            <div className="modal-heading">
              <div><span className="eyebrow">TEAM ACCESS</span><h2 id="create-title">Create an employee</h2><p>The account is active immediately and can sign in with the password you set.</p></div>
              <button className="icon-button" aria-label="Close create dialog" onClick={() => setCreateOpen(false)}><X size={19} /></button>
            </div>
            <form className="invite-form" onSubmit={createEmployee}>
              <label className="field-label" htmlFor="create-name">Employee name</label>
              <input autoFocus className="text-input" id="create-name" value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} placeholder="Full name" required minLength={2} maxLength={120} />
              <label className="field-label" htmlFor="create-email">JSAN work email</label>
              <input className="text-input" id="create-email" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="name@jsanconsulting.com" required />
              <label className="field-label" htmlFor="create-role">Assigned role</label>
              <select className="text-input" id="create-role" value={form.roleKey} onChange={(event) => setForm({ ...form, roleKey: event.target.value })}>
                {roles.map((role) => <option value={role.key} key={role.key}>{role.name}</option>)}
              </select>
              <label className="field-label" htmlFor="create-password">Initial password</label>
              <input className="text-input" id="create-password" type="text" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="At least 12 characters" required />
              <p className="field-hint">Must include uppercase, lowercase, a number, and a symbol. Share it securely; the employee can change it later.</p>
              {canManagePermissions && availablePermissions.length > 0 && (
                <>
                  <label className="field-label">Additional access (optional)</label>
                  <div className="permission-toggle-grid">
                    {availablePermissions.map((permission) => (
                      <label className="permission-toggle" key={permission.key}>
                        <input type="checkbox" checked={form.permissions.includes(permission.key)} onChange={() => setForm({ ...form, permissions: toggle(form.permissions, permission.key) })} />
                        <span><strong>{permission.key}</strong><small>{permission.description}</small></span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              <div className="modal-actions">
                <button className="button button-secondary" type="button" onClick={() => setCreateOpen(false)}>Cancel</button>
                <button className="button button-primary" disabled={busy} type="submit" aria-busy={busy}>{busy ? "Creating..." : "Create employee"}</button>
              </div>
            </form>
          </section>
        </div>
      )}

      {rolesFor && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRolesFor(null); }}>
          <section aria-labelledby="roles-title" aria-modal="true" className="modal-panel" role="dialog">
            <div className="modal-heading"><div><span className="eyebrow">TEAM ACCESS</span><h2 id="roles-title">Manage roles</h2><p>{rolesFor.fullName} · {rolesFor.email}</p></div><button className="icon-button" aria-label="Close roles dialog" onClick={() => setRolesFor(null)}><X size={19} /></button></div>
            <div className="permission-toggle-grid">{roles.map((role) => <label className="permission-toggle" key={role.key}><input type="checkbox" checked={roleDraft.includes(role.key)} onChange={() => setRoleDraft(toggle(roleDraft, role.key))} /><span><strong>{role.name}</strong></span></label>)}</div>
            {error && <p className="form-message form-message-error" role="alert">{error}</p>}
            <div className="modal-actions"><button className="button button-secondary" type="button" disabled={busy} onClick={() => setRolesFor(null)}>Cancel</button><button className="button button-primary" type="button" disabled={!roleDraft.length || busy} aria-busy={busy} onClick={() => void saveRoles()}>{busy ? "Saving..." : "Save roles"}</button></div>
          </section>
        </div>
      )}

      {resetFor && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setResetFor(null); }}>
          <section aria-labelledby="reset-title" aria-modal="true" className="modal-panel" role="dialog">
            <div className="modal-heading">
              <div><span className="eyebrow">ACCOUNT RECOVERY</span><h2 id="reset-title">Reset password</h2><p>{resetFor.fullName} · {resetFor.email}</p></div>
              <button className="icon-button" aria-label="Close reset dialog" onClick={() => setResetFor(null)}><X size={19} /></button>
            </div>
            <form className="invite-form" onSubmit={submitReset}>
              <label className="field-label" htmlFor="reset-password">Temporary password</label>
              <input autoFocus autoComplete="off" className="text-input" id="reset-password" type="text" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} placeholder="At least 12 characters" required maxLength={72} />
              <button className="text-link" type="button" onClick={() => setResetPassword(generateTemporaryPassword())}>Generate a strong password</button>
              <p className="field-hint">Must include uppercase, lowercase, a number, and a symbol. The employee is signed out everywhere and must choose their own password when they next sign in. Share the temporary password privately.</p>
              {resetError && <p className="form-message form-message-error" role="alert">{resetError}</p>}
              <div className="modal-actions">
                <button className="button button-secondary" type="button" onClick={() => setResetFor(null)}>Cancel</button>
                <button className="button button-primary" disabled={busy} type="submit" aria-busy={busy}>{busy ? "Resetting..." : "Reset password"}</button>
              </div>
            </form>
          </section>
        </div>
      )}

      {permissionsFor && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPermissionsFor(null); }}>
          <section aria-labelledby="perm-title" aria-modal="true" className="modal-panel" role="dialog">
            <div className="modal-heading">
              <div><span className="eyebrow">ADDITIONAL ACCESS</span><h2 id="perm-title">Manage access</h2><p>{permissionsFor.fullName} · {permissionsFor.email}</p></div>
              <button className="icon-button" aria-label="Close access dialog" onClick={() => setPermissionsFor(null)}><X size={19} /></button>
            </div>
            <div className="invite-form">
              <div className="permission-toggle-grid">
                {availablePermissions.map((permission) => (
                  <label className="permission-toggle" key={permission.key}>
                    <input type="checkbox" checked={permissionDraft.includes(permission.key)} onChange={() => setPermissionDraft(toggle(permissionDraft, permission.key))} />
                    <span><strong>{permission.key}</strong><small>{permission.description}</small></span>
                  </label>
                ))}
              </div>
              <div className="modal-actions">
                <button className="button button-secondary" type="button" onClick={() => setPermissionsFor(null)}>Cancel</button>
                <button className="button button-primary" disabled={busy} type="button" onClick={() => void savePermissions()} aria-busy={busy}>{busy ? "Saving..." : "Save access"}</button>
              </div>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

// A 16-character temporary password that always meets the password policy. Ambiguous characters
// (0/O, 1/l/I) are left out so it is easy to read out or type.
function generateTemporaryPassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@#$%^&*-_=+?"];
  const all = sets.join("");
  const random = (max: number) => crypto.getRandomValues(new Uint32Array(1))[0] % max;
  const chars = [...sets.map((set) => set[random(set.length)]), ...Array.from({ length: 12 }, () => all[random(all.length)])];
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = random(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }
  return chars.join("");
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}
