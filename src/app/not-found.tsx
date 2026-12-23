import Link from "next/link";

export default function NotFound() {
  return (
    <div className="route-status route-standalone">
      <h1>Page not found</h1>
      <p>The page you are looking for does not exist or has moved.</p>
      <div className="route-actions"><Link className="button button-primary" href="/dashboard">Go to dashboard</Link></div>
    </div>
  );
}