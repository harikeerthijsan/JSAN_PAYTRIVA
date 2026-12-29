import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { RolePicker } from "@/components/role-picker";
import { getCurrentUser } from "@/lib/auth";

export default async function ChooseRolePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (user.mustChangePassword) redirect("/change-password");
  if (user.availableRoles.length < 2) redirect("/dashboard");
  return <AuthCard eyebrow="YOUR WORKSPACE" title="Choose your role." description="Select how you want to work in this session."><RolePicker roles={user.availableRoles} /></AuthCard>;
}
