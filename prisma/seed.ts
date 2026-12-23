import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { z } from "zod";
import { createEmployeeSchema, passwordMeetsPolicy } from "../src/lib/validation";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured before seeding.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

const roleDefinitions = [
  { key: "REQUESTOR", name: "Requestor", description: "Access to the employee's own account and requestor workspace." },
  { key: "ACCOUNTS_PAYABLE", name: "Accounts Payable", description: "Access to AP workspace and permitted user administration." },
  { key: "APPROVER", name: "Approver", description: "Access to assigned approval workspace." },
  { key: "TRAVEL_DESK", name: "Travel Desk", description: "Manage travel bookings, drafts, finance, and recurring imports." },
  { key: "EXPENSE_TEAM", name: "Expense Team", description: "Assign expense numbers to external travel bookings and record the client's claim decision." },
] as const;

const permissionDefinitions = [
  { key: "profile:read", description: "View the signed-in employee's own profile." },
  { key: "profile:write", description: "Update the signed-in employee's own profile." },
  { key: "users:read", description: "View employee accounts and assigned roles." },
  { key: "users:invite", description: "Invite employees to activate an account." },
  { key: "users:assign_role", description: "Assign one of the three standard employee roles." },
  { key: "users:activate", description: "Activate or deactivate employee accounts." },
  { key: "ap:access", description: "Access the Accounts Payable workspace." },
  { key: "approvals:access", description: "Access the assigned approver workspace." },
  { key: "platform:admin", description: "Manage explicit platform-level user permissions." },
  { key: "payments:create", description: "Create, edit, and submit the employee's own payment requests." },
  { key: "payments:read_own", description: "View the employee's own payment requests and attached documents." },
  { key: "payments:read_all", description: "View submitted payment requests across the organization." },
  { key: "payments:manage_masters", description: "Manage payment entities, currencies, projects, cost centers, and exchange rates." },
  { key: "payments:correct", description: "Correct confirmed payment details with a reason and immutable audit record." },
  { key: "payments:read_payment_account", description: "View restricted bank and payment account details." },
  { key: "payments:read_payment_proof", description: "View uploaded payment proof documents." },
  { key: "reports:access", description: "Access the consolidated management dashboard and financial reports." },
  { key: "travel:access", description: "Open Travel Management and read the employee's own travel bookings." },
  { key: "travel:draft", description: "Create and manage the employee's own travel booking drafts." },
  { key: "travel:finance", description: "Manage travel payment transactions, allocations, FX, billing, refunds, and credit shells, and view restricted travel financial detail." },
  { key: "travel:import", description: "Download the travel import template, and preview and confirm recurring Excel imports." },
  { key: "travel:read_all", description: "View travel bookings, finance detail, and reports across all employees (read-only; writes stay creator-scoped)." },
  { key: "travel:expense", description: "Manage expense claims for finalized external travel bookings: expense number, status, approved amount and comments." },
] as const;

const rolePermissions: Record<string, string[]> = {
  REQUESTOR: ["profile:read", "profile:write", "payments:create", "payments:read_own"],
  ACCOUNTS_PAYABLE: [
    "profile:read",
    "profile:write",
    "users:read",
    "users:invite",
    "users:assign_role",
    "users:activate",
    "ap:access",
    "payments:read_all",
  ],
  APPROVER: ["profile:read", "profile:write", "approvals:access"],
  TRAVEL_DESK: [
    "profile:read",
    "profile:write",
    "travel:access",
    "travel:draft",
    "travel:finance",
    "travel:import",
  ],
  EXPENSE_TEAM: ["profile:read", "profile:write", "travel:access", "travel:read_all", "travel:expense"],
};

async function seedRoleLogins(adminId: string, adminEmail: string, initialPassword: string) {
  const domain = adminEmail.split("@")[1];
  const password = process.env.ROLE_LOGIN_PASSWORD || initialPassword;
  const definitions = [
    { roleKey: "REQUESTOR", fullName: "PAYTRIVA Requestor", email: process.env.ROLE_REQUESTOR_EMAIL || "requestor@" + domain },
    { roleKey: "ACCOUNTS_PAYABLE", fullName: "PAYTRIVA Accounts Payable", email: process.env.ROLE_ACCOUNTS_PAYABLE_EMAIL || "ap@" + domain },
    { roleKey: "APPROVER", fullName: "PAYTRIVA Approver", email: process.env.ROLE_APPROVER_EMAIL || "approver@" + domain },
    { roleKey: "TRAVEL_DESK", fullName: "PAYTRIVA Travel Desk", email: process.env.ROLE_TRAVEL_DESK_EMAIL || "travel@" + domain },
  ];
  const inputs = definitions.map((definition) => createEmployeeSchema.parse({ ...definition, password }));
  const emails = inputs.map((input) => input.email);
  if (new Set(emails).size !== emails.length || emails.includes(adminEmail)) {
    throw new Error("Role login emails must be distinct from each other and the administrator. Set ROLE_REQUESTOR_EMAIL, ROLE_ACCOUNTS_PAYABLE_EMAIL or ROLE_APPROVER_EMAIL to resolve a collision.");
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const result = await db.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe("SELECT pg_advisory_xact_lock(16112026)");
    const accounts: { role: string; email: string; status: string }[] = [];
    for (const input of inputs) {
      const role = await transaction.role.findUniqueOrThrow({ where: { key: input.roleKey } });
      const existing = await transaction.user.findUnique({
        where: { email: input.email },
        include: { roles: { include: { role: true } } },
      });
      if (existing) {
        if (!existing.isActive || !existing.activatedAt || !existing.passwordHash ||
            existing.roles.length !== 1 || existing.roles[0].role.key !== input.roleKey) {
          throw new Error("The existing account " + input.email + " cannot be used for the requested role login. Manage that account explicitly or choose another role email.");
        }
        const matches = await bcrypt.compare(password, existing.passwordHash);
        accounts.push({
          role: role.name,
          email: existing.email,
          status: matches ? "Ready (setup password matches)" : "Existing account retained; use its current password",
        });
        continue;
      }
      const user = await transaction.user.create({
        data: {
          email: input.email,
          fullName: input.fullName,
          passwordHash,
          isActive: true,
          activatedAt: new Date(),
          roles: { create: { roleId: role.id, assignedById: adminId } },
        },
      });
      await transaction.auditLog.create({
        data: {
          actorId: adminId,
          actorName: "PAYTRIVA role-login setup",
          action: "ROLE_LOGIN_CREATED",
          entityType: "USER",
          entityId: user.id,
          summary: "Created an activated " + role.name + " login.",
          newValue: { email: user.email, roleKey: role.key },
        },
      });
      accounts.push({ role: role.name, email: user.email, status: "Created; use the configured setup password" });
    }
    return accounts;
  }, { timeout: 30000 });
  console.table(result);
  console.info("New role logins use ROLE_LOGIN_PASSWORD when set, otherwise INITIAL_ADMIN_PASSWORD. Existing account passwords are retained.");
}

async function seed() {
  const rawEmail = process.env.INITIAL_ADMIN_EMAIL;
  const rawPassword = process.env.INITIAL_ADMIN_PASSWORD;
  const rawName = process.env.INITIAL_ADMIN_NAME ?? "PAYTRIVA Administrator";
  const parsedEmail = z.string().email().safeParse(rawEmail?.trim().toLowerCase());
  if (!parsedEmail.success || !rawPassword || !passwordMeetsPolicy(rawPassword)) {
    throw new Error(
      "Set INITIAL_ADMIN_EMAIL, INITIAL_ADMIN_PASSWORD (12+ characters, no more than 72 UTF-8 bytes, with uppercase, lowercase, a number, and a symbol), and optionally INITIAL_ADMIN_NAME before seeding.",
    );
  }
  const allowedDomain = process.env.ALLOWED_EMAIL_DOMAIN?.trim().toLowerCase();
  if (allowedDomain && !parsedEmail.data.endsWith(`@${allowedDomain}`)) {
    throw new Error("INITIAL_ADMIN_EMAIL must use the configured ALLOWED_EMAIL_DOMAIN.");
  }

  const roles = new Map<string, string>();
  for (const definition of roleDefinitions) {
    const role = await db.role.upsert({
      where: { key: definition.key },
      create: definition,
      update: { name: definition.name, description: definition.description },
    });
    roles.set(role.key, role.id);
  }

  const permissions = new Map<string, string>();
  for (const definition of permissionDefinitions) {
    const permission = await db.permission.upsert({
      where: { key: definition.key },
      create: definition,
      update: { description: definition.description },
    });
    permissions.set(permission.key, permission.id);
  }

  for (const [roleKey, permissionKeys] of Object.entries(rolePermissions)) {
    await db.rolePermission.createMany({
      data: permissionKeys.map((key) => ({
        roleId: roles.get(roleKey)!,
        permissionId: permissions.get(key)!,
      })),
      skipDuplicates: true,
    });
  }

  const passwordHash = await bcrypt.hash(rawPassword, 12);
  const admin = await db.user.upsert({
    where: { email: parsedEmail.data },
    create: {
      fullName: rawName.trim(),
      email: parsedEmail.data,
      passwordHash,
      activatedAt: new Date(),
      isActive: true,
    },
    update: { fullName: rawName.trim() },
  });
  await db.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: roles.get("ACCOUNTS_PAYABLE")! } },
    create: {
      userId: admin.id,
      roleId: roles.get("ACCOUNTS_PAYABLE")!,
      assignedById: admin.id,
    },
    update: {},
  });
  await db.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: roles.get("TRAVEL_DESK")! } },
    create: {
      userId: admin.id,
      roleId: roles.get("TRAVEL_DESK")!,
      assignedById: admin.id,
    },
    update: {},
  });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: admin.id, permissionId: permissions.get("platform:admin")! } },
    create: {
      userId: admin.id,
      permissionId: permissions.get("platform:admin")!,
      grantedById: admin.id,
    },
    update: {},
  });
  for (const permissionKey of ["payments:correct", "payments:read_payment_account", "payments:read_payment_proof", "reports:access", "travel:read_all"]) {
    const permissionId = permissions.get(permissionKey);
    if (!permissionId) throw new Error(`Permission ${permissionKey} was not initialized.`);
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: admin.id, permissionId } },
      create: { userId: admin.id, permissionId, grantedById: admin.id },
      update: {},
    });
  }
  const paymentAdminPermission = permissions.get("payments:manage_masters");
  if (!paymentAdminPermission) throw new Error("Payment master permission was not initialized.");
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: admin.id, permissionId: paymentAdminPermission } },
    create: {
      userId: admin.id,
      permissionId: paymentAdminPermission,
      grantedById: admin.id,
    },
    update: {},
  });
  await db.paymentCurrency.upsert({
    where: { code: "USD" },
    create: { code: "USD", name: "US Dollar", symbol: "$", decimalPlaces: 2 },
    update: { name: "US Dollar", symbol: "$", decimalPlaces: 2, isActive: true },
  });
  console.info("Administrator login: " + admin.email + " (existing password retained on repeated setup).");
  if (process.argv.includes("--role-logins")) {
    await seedRoleLogins(admin.id, parsedEmail.data, rawPassword);
  }
}

seed()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Database seeding failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
