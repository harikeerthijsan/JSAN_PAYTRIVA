"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { ArrowRight, KeyRound, LockKeyhole } from "lucide-react";
import { useToastState, toast } from "@/components/toast";

/** Shown after an employee signs in with a password an administrator set for them. */
export function FirstLoginPasswordForm() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useToastState("error");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/users/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to change your password.");
      toast.success("Your password has been changed.");
      router.replace("/dashboard");
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to change your password.");
      setBusy(false);
    }
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    router.replace("/");
    router.refresh();
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label className="field-label" htmlFor="current-password">Password from your administrator</label>
      <div className="input-wrap">
        <LockKeyhole size={17} aria-hidden="true" />
        <input autoComplete="current-password" id="current-password" maxLength={72} type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
      </div>
      <label className="field-label" htmlFor="new-password">New password</label>
      <div className="input-wrap">
        <KeyRound size={17} aria-hidden="true" />
        <input autoComplete="new-password" id="new-password" minLength={12} maxLength={72} type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
      </div>
      <label className="field-label" htmlFor="confirm-password">Confirm new password</label>
      <div className="input-wrap">
        <KeyRound size={17} aria-hidden="true" />
        <input autoComplete="new-password" id="confirm-password" minLength={12} maxLength={72} type="password" value={confirmPassword} aria-invalid={error === "The new passwords do not match."} onChange={(event) => setConfirmPassword(event.target.value)} required />
      </div>
      <p className="password-hint">At least 12 characters with uppercase, lowercase, a number, and a symbol.</p>
      {error && <p className="form-message form-message-error" role="alert">{error}</p>}
      <button className="button button-primary auth-submit" disabled={busy} aria-busy={busy} type="submit">
        {busy ? "Saving..." : "Set my password"}
        {!busy && <ArrowRight size={17} />}
      </button>
      <button className="text-link" type="button" onClick={() => void signOut()}>Sign out</button>
    </form>
  );
}
