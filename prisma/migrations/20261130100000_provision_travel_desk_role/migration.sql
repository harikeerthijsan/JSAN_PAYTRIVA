INSERT INTO "Role" ("id", "key", "name", "description")
VALUES (gen_random_uuid()::text, 'TRAVEL_DESK', 'Travel Desk', 'Manage travel bookings, drafts, finance, and recurring imports.')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "Permission" ("id", "key", "description")
SELECT gen_random_uuid()::text, capability.key, capability.description
FROM (VALUES
    ('profile:read', 'View own profile.'),
    ('profile:write', 'Update own profile.'),
    ('travel:access', 'Open Travel Management and read the employee''s own travel bookings.'),
    ('travel:draft', 'Create and manage the employee''s own travel booking drafts.'),
    ('travel:finance', 'Manage travel transactions, allocations, FX, billing, refunds, and credit shells.'),
    ('travel:import', 'Download the travel import template, and preview and confirm recurring Excel imports.'),
    ('travel:read_all', 'View travel bookings, finance detail, and reports across all employees (read-only; writes stay creator-scoped).')
) AS capability(key, description)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT role."id", permission."id"
FROM "Role" AS role
CROSS JOIN "Permission" AS permission
WHERE role."key" = 'TRAVEL_DESK'
    AND permission."key" IN ('profile:read', 'profile:write', 'travel:access', 'travel:draft', 'travel:finance', 'travel:import')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
