"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function RolePicker({ roles }: { roles: { key: string; name: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function choose(roleKey: string) {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/role", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roleKey }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to select role.");
      router.replace("/dashboard"); router.refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to select role."); setBusy(false); }
  }
  return <div className="auth-form" role="group" aria-label="Choose a role">
    {error && <p className="form-message form-message-error" role="alert">{error}</p>}
    {roles.map((role) => <button className="button button-secondary auth-submit" key={role.key} disabled={busy} type="button" onClick={() => void choose(role.key)}>Continue as {role.name}</button>)}
    <p className="auth-helper">You can switch roles later from the navigation menu.</p>
  </div>;
}
