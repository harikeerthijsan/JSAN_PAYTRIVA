// Shown instantly inside the workspace shell while a page's data loads on the server.
export default function WorkspaceLoading() {
  return (
    <div className="route-status" role="status" aria-live="polite">
      <span className="route-spinner" aria-hidden="true" />
      <p>Loading…</p>
    </div>
  );
}