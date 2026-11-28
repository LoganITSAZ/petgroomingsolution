import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { StaffRole } from "@prisma/client";

/**
 * The database is the authority on what someone may do.
 *
 * A JWT is a snapshot from sign-in: granting or revoking a role does not
 * change a token that is already out there, and tokens minted before staff
 * could hold several roles carry no `roles` array at all. Anything that gates
 * access resolves the current roles here instead of trusting the session.
 *
 * Wrapped in React's `cache` so the several gates on one render — the shell's
 * sidebar, the admin layout's redirect, a page's own check — share a single
 * query per request.
 */
export const getStaffRoles = cache(async function getStaffRoles(staffId: string): Promise<StaffRole[]> {
  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: { roles: true, isActive: true },
  });
  if (!staff || !staff.isActive) return [];
  return staff.roles;
});

/** Current roles of the signed-in staff member; empty for customers and guests. */
async function currentStaffRoles(): Promise<StaffRole[]> {
  const session = await auth();
  if (!session?.user || session.user.userType !== "staff") return [];
  return getStaffRoles(session.user.id);
}

export async function currentStaffIsAdmin(): Promise<boolean> {
  return (await currentStaffRoles()).includes(StaffRole.ADMIN);
}

/**
 * Roles that run the shop.
 *
 * A manager does everything in the admin panel a shop owner does — prices,
 * schedule, staff, waiver, promotions — and none of the technical screens: system
 * status and the notification credentials stay with ADMIN. ADMIN is a superset
 * of MANAGER, so an owner never needs both.
 */
const MANAGING_ROLES: StaffRole[] = [StaffRole.ADMIN, StaffRole.MANAGER];

export function canManage(roles: readonly StaffRole[]): boolean {
  return roles.some((role) => MANAGING_ROLES.includes(role));
}

/** Signed-in staff member runs the shop (admin or manager). */
export async function currentStaffCanManage(): Promise<boolean> {
  return canManage(await currentStaffRoles());
}

export type StaffEditRefusal = "admin_only" | "self_lockout";

/**
 * Whether a staff edit may go ahead. Pure, so the rule is tested on its own.
 *
 * A manager runs the shop but does not own the technical screens, so a manager
 * may neither grant ADMIN nor touch an admin's row — otherwise they could make
 * themselves an admin, or reset an admin's password and sign in as them.
 * Nobody may remove their own access to the admin panel, or deactivate
 * themselves: that is not recoverable from inside the app.
 */
export function staffEditRefusal(edit: {
  callerId: string;
  callerRoles: readonly StaffRole[];
  /** null when creating. */
  target: { id: string; roles: readonly StaffRole[] } | null;
  nextRoles: readonly StaffRole[];
  nextActive: boolean;
}): StaffEditRefusal | null {
  const callerIsAdmin = edit.callerRoles.includes(StaffRole.ADMIN);
  if (!callerIsAdmin) {
    if (edit.nextRoles.includes(StaffRole.ADMIN)) return "admin_only";
    if (edit.target?.roles.includes(StaffRole.ADMIN)) return "admin_only";
  }
  if (edit.target?.id === edit.callerId) {
    const losesAdmin = callerIsAdmin && !edit.nextRoles.includes(StaffRole.ADMIN);
    if (losesAdmin || !canManage(edit.nextRoles) || !edit.nextActive) return "self_lockout";
  }
  return null;
}
