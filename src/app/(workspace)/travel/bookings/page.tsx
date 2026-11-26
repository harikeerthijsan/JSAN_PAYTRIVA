import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { TravelTabs } from "@/components/travel-tabs";
import { TravelBookings } from "@/components/travel-bookings";

export const metadata: Metadata = { title: "Travel Management" };

export default async function TravelBookingsPage({ searchParams }: { searchParams: Promise<{ status?: string; type?: string; search?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (!user.permissions.includes("travel:access") && !user.permissions.includes("travel:draft")) redirect("/dashboard");
  const params = await searchParams;
  return (
    <div>
      <div className="page-heading">
        <div><span className="eyebrow">TRAVEL MANAGEMENT</span><h1>All Bookings</h1><p>Create supplier reservation drafts and add traveler expense rows.</p></div>
      </div>
      <TravelTabs active="bookings" />
      <TravelBookings
        canDraft={user.permissions.includes("travel:draft")}
        canFinance={user.permissions.includes("travel:finance")}
        canImport={user.permissions.includes("travel:import")}
        initialStatus={typeof params.status === "string" ? params.status : ""}
        initialType={typeof params.type === "string" ? params.type : ""}
        initialSearch={typeof params.search === "string" ? params.search : ""}
      />
    </div>
  );
}
