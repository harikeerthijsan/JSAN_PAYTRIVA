import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { PaymentRequestImport } from "@/components/payment-request-import";

export const metadata = { title: "Bulk upload payment requests" };

export default async function PaymentRequestImportPage() {
  const user = await getCurrentUser();
  if (!user?.permissions.includes("payments:create")) redirect("/dashboard");
  return <PaymentRequestImport />;
}
