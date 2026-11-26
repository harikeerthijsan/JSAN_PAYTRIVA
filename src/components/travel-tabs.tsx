import Link from "next/link";

const TABS = [
  { href: "/travel/overview", label: "Overview", key: "overview" },
  { href: "/travel/bookings", label: "All Bookings", key: "bookings" },
  { href: "/travel/reports", label: "Reports", key: "reports" },
] as const;

export function TravelTabs({ active }: { active: "overview" | "bookings" | "reports" }) {
  return (
    <nav className="travel-tabs" aria-label="Travel Management sections">
      {TABS.map((tab) => (
        <Link key={tab.key} href={tab.href} className={`travel-tab${tab.key === active ? " travel-tab-active" : ""}`} aria-current={tab.key === active ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
