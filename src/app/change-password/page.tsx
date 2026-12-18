import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { FirstLoginPasswordForm } from "@/components/first-login-password-form";
import { getCurrentUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Choose your password" };

export default async function ChangePasswordPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (!user.mustChangePassword) redirect("/dashboard");
  return (
    <AuthCard
      eyebrow="FIRST SIGN-IN"
      title="Choose your own password."
      description="Your administrator set a temporary password for you. Replace it with one only you know before continuing."
    >
      <FirstLoginPasswordForm />
    </AuthCard>
  );
}
