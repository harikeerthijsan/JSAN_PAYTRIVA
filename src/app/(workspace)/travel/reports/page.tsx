import { canOpenTravel } from "@/lib/travel-access";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { TravelTabs } from "@/components/travel-tabs";
import { TravelReports } from "@/components/travel-reports";

export const metadata: Metadata = { title: "Travel Management" };

export default async function TravelReportsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (!canOpenTravel(user.permissions)) redirect("/dashboard");
  return (
    <div>
      <div className="page-heading">
        <div><span className="eyebrow">TRAVEL MANAGEMENT</span><h1>Reports</h1><p>Filtered travel reports with XLSX export. Amounts are in USD using stored conversions.</p></div>
      </div>
      <TravelTabs active="reports" />
      <TravelReports canFinance={user.permissions.includes("travel:finance")} />
    </div>
  );
}
