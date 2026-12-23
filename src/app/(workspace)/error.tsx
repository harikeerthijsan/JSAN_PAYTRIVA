"use client";

import Link from "next/link";
import { useEffect } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";

// Friendly fallback for unexpected errors on workspace pages. The navigation stays usable,
// and the reference code matches the server log entry for support.
export default function WorkspaceError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="route-status route-error" role="alert">
      <TriangleAlert size={28} aria-hidden="true" />
      <h1>Something went wrong</h1>
      <p>This page could not be loaded. Your saved work is not affected. Try again, or go back to the dashboard.</p>
      {digest && <p className="route-digest">Reference: {digest}</p>}
      <div className="route-actions">
        <button className="button button-primary" type="button" onClick={() => retry()}><RefreshCw size={15} /> Try again</button>
        <Link className="button button-secondary" href="/dashboard">Go to dashboard</Link>
      </div>
    </div>
  );
}