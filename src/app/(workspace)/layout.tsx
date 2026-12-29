import { redirect } from "next/navigation";
import { WorkspaceShell } from "@/components/workspace-shell";
import { getCurrentUser } from "@/lib/auth";

export default async function WorkspaceLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  if (user.mustChangePassword) redirect("/change-password");
  if (user.mustSelectRole) redirect("/choose-role");
  return <WorkspaceShell user={user}>{children}</WorkspaceShell>;
}
