"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { ArrowRight, KeyRound, LockKeyhole } from "lucide-react";
import { useToastState, toast } from "@/components/toast";

export function ActivationForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useToastState("error");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (!token) {
      setError("This link is missing its security token.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to update your password.");
      window.history.replaceState(null, "", window.location.pathname);
      toast.success("Your account is active.");
      router.replace("/dashboard");
      router.refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Unable to update your password.";
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label className="field-label" htmlFor="new-password">New password</label>
      <div className="input-wrap">
        <KeyRound size={17} aria-hidden="true" />
        <input
          autoComplete="new-password"
          id="new-password"
          minLength={12}
          maxLength={72}
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </div>
      <label className="field-label" htmlFor="confirm-password">Confirm password</label>
      <div className="input-wrap">
        <LockKeyhole size={17} aria-hidden="true" />
        <input
          autoComplete="new-password"
          id="confirm-password"
          minLength={12}
          maxLength={72}
          type="password"
          value={confirm}
          aria-invalid={error === "Passwords do not match."}
          onChange={(event) => setConfirm(event.target.value)}
          required
        />
      </div>
      <p className="password-hint">At least 12 characters with uppercase, lowercase, a number, and a symbol; maximum 72 UTF-8 bytes.</p>
      {error && <p className="form-message form-message-error" role="alert">{error}</p>}
      <button className="button button-primary auth-submit" disabled={busy} aria-busy={busy} type="submit">
        {busy ? "Saving..." : "Activate account"}
        {!busy && <ArrowRight size={17} />}
      </button>
    </form>
  );
}
