import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";

type TabKey = "overview" | "bookings" | "claims" | "reports";

const TABS: ReadonlyArray<{ href: string; label: string; key: TabKey; claimsOnly?: boolean }> = [
  { href: "/travel/overview", label: "Overview", key: "overview" },
  { href: "/travel/bookings", label: "All Bookings", key: "bookings" },
  { href: "/travel/expense-claims", label: "Expense claims", key: "claims", claimsOnly: true },
  { href: "/travel/reports", label: "Reports", key: "reports" },
];

export function canSeeClaimsTab(permissions: readonly string[]) {
  return permissions.includes("travel:expense") || permissions.includes("travel:read_all") || permissions.includes("platform:admin");
}

export async function TravelTabs({ active }: { active: TabKey }) {
  const user = await getCurrentUser();
  const showClaims = user ? canSeeClaimsTab(user.permissions) : false;
  return (
    <nav className="travel-tabs" aria-label="Travel Management sections">
      {TABS.filter((tab) => !tab.claimsOnly || showClaims).map((tab) => (
        <Link key={tab.key} href={tab.href} className={`travel-tab${tab.key === active ? " travel-tab-active" : ""}`} aria-current={tab.key === active ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
