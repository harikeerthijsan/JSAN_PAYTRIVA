import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { TravelTabs } from "@/components/travel-tabs";
import { TravelOverview } from "@/components/travel-overview";

export const metadata: Metadata = { title: "Travel Management" };

export default async function TravelOverviewPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (!user.permissions.includes("travel:access") && !user.permissions.includes("travel:draft")) redirect("/dashboard");
  return (
    <div>
      <div className="page-heading">
        <div><span className="eyebrow">TRAVEL MANAGEMENT</span><h1>Overview</h1><p>Booking and expense KPIs across your travel bookings.</p></div>
      </div>
      <TravelTabs active="overview" />
      <TravelOverview />
    </div>
  );
}
