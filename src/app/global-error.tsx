"use client";

// Last-resort fallback when the root layout itself fails. It renders its own document, so the
// app stylesheet is not available and the styling is inline.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "system-ui, sans-serif", background: "#f6f8f8", color: "#1d363e" }}>
        <title>PAYTRIVA · Something went wrong</title>
        <main style={{ textAlign: "center", padding: 24, maxWidth: 420 }}>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ color: "#5d6f74", fontSize: 14, lineHeight: 1.5, margin: "0 0 18px" }}>PAYTRIVA could not load. Your saved work is not affected.</p>
          <button type="button" onClick={() => retry()} style={{ padding: "10px 18px", border: 0, borderRadius: 8, background: "#2563eb", color: "#fff", fontSize: 14, cursor: "pointer" }}>Try again</button>
        </main>
      </body>
    </html>
  );
}