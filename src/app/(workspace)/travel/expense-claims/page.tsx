import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { TravelTabs, canSeeClaimsTab } from "@/components/travel-tabs";
import { ExpenseClaims } from "@/components/expense-claims";

export const metadata: Metadata = { title: "Travel Management" };

export default async function ExpenseClaimsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (!canSeeClaimsTab(user.permissions)) redirect("/travel/overview");
  const params = await searchParams;
  return (
    <div>
      <div className="page-heading">
        <div><span className="eyebrow">TRAVEL MANAGEMENT</span><h1>Expense claims</h1><p>Finalized external bookings. Add the expense number, then record the client&apos;s decision and approved amount.</p></div>
      </div>
      <TravelTabs active="claims" />
      <ExpenseClaims canManage={user.permissions.includes("travel:expense")} initialStatus={typeof params.status === "string" ? params.status : ""} />
    </div>
  );
}
