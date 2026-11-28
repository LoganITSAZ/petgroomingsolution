import { describe, expect, it, vi } from "vitest";
import { StaffRole } from "@prisma/client";

vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T>(fn: T) => fn }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

import { staffEditRefusal } from "./staff-roles";

const { ADMIN, MANAGER, GROOMER } = StaffRole;
const base = { callerId: "me", nextActive: true };

describe("staffEditRefusal", () => {
  it("stops a manager granting ADMIN, to anyone or themselves", () => {
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target: null, nextRoles: [ADMIN] })).toBe("admin_only");
    expect(
      staffEditRefusal({ ...base, callerRoles: [MANAGER], target: { id: "me", roles: [MANAGER] }, nextRoles: [MANAGER, ADMIN] })
    ).toBe("admin_only");
  });

  it("stops a manager editing or deactivating an admin", () => {
    const target = { id: "boss", roles: [ADMIN] };
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target, nextRoles: [GROOMER] })).toBe("admin_only");
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target, nextRoles: [ADMIN], nextActive: false })).toBe("admin_only");
  });

  it("lets a manager save their own row and manage groomers", () => {
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target: { id: "me", roles: [MANAGER] }, nextRoles: [MANAGER, GROOMER] })).toBeNull();
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target: { id: "g", roles: [GROOMER] }, nextRoles: [GROOMER] })).toBeNull();
  });

  it("refuses removing your own access or deactivating yourself", () => {
    expect(staffEditRefusal({ ...base, callerRoles: [ADMIN], target: { id: "me", roles: [ADMIN] }, nextRoles: [MANAGER] })).toBe("self_lockout");
    expect(staffEditRefusal({ ...base, callerRoles: [MANAGER], target: { id: "me", roles: [MANAGER] }, nextRoles: [GROOMER] })).toBe("self_lockout");
    expect(staffEditRefusal({ ...base, callerRoles: [ADMIN], target: { id: "me", roles: [ADMIN] }, nextRoles: [ADMIN], nextActive: false })).toBe("self_lockout");
  });

  it("lets an admin grant ADMIN and edit other admins", () => {
    expect(staffEditRefusal({ ...base, callerRoles: [ADMIN], target: { id: "other", roles: [ADMIN] }, nextRoles: [MANAGER] })).toBeNull();
    expect(staffEditRefusal({ ...base, callerRoles: [ADMIN], target: null, nextRoles: [ADMIN] })).toBeNull();
  });
});
