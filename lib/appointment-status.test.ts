import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every status change in the app goes through `changeAppointmentStatus()`, and
 * the part worth pinning down is when the owner hears: once per household,
 * once per dog, never on a re-save. Prisma is an in-memory table; the
 * transaction runs callers one at a time, which is what the advisory lock
 * buys in Postgres.
 */

type Row = {
  id: string;
  customerId: string;
  scheduledAt: Date;
  status: string;
  checkedInAt: Date | null;
  completedAt: Date | null;
  stationId: string | null;
  kennelId: string | null;
  history: string[];
};

const db = vi.hoisted(() => ({ rows: new Map<string, Row>() }));
const told = vi.hoisted(() => [] as string[][]);

vi.mock("@/lib/prisma", () => {
  let queue: Promise<unknown> = Promise.resolve();
  const appointment = {
    findUnique: async ({ where }: { where: { id: string } }) => db.rows.get(where.id) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = db.rows.get(where.id)!;
      row.status = data.status as string;
      if (data.checkedInAt !== undefined) row.checkedInAt = data.checkedInAt as Date | null;
      if (data.completedAt !== undefined) row.completedAt = data.completedAt as Date | null;
      row.history.push(row.status);
      return { ...row, customer: { firstName: "Ana", lastName: "Ruiz", phone: null, email: "ana@x.test", smsOptOut: false, voiceOptOut: false } };
    },
    updateMany: async ({ where, data }: { where: { id: { in: string[] }; status: string }; data: { status: string } }) => {
      let count = 0;
      for (const id of where.id.in) {
        const row = db.rows.get(id)!;
        if (row.status === where.status) {
          row.status = data.status;
          count++;
        }
      }
      return { count };
    },
    findMany: async ({ where }: { where: { customerId?: string; id?: { in: string[] } } }) => {
      if (where.id) return where.id.in.map((id) => ({ id, pet: { name: id } }));
      return [...db.rows.values()]
        .filter((row) => row.customerId === where.customerId)
        .map((row) => ({
          id: row.id,
          status: row.status,
          statusHistory: row.history.includes("READY_PICKUP") ? [{ id: "h" }] : [],
        }));
    },
  };
  const prisma = {
    appointment,
    visitEvent: { findMany: async () => [] },
    visitPhoto: { count: async () => 0 },
    $executeRaw: async () => 0,
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      const run = queue.then(() => fn(prisma));
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return { prisma };
});
vi.mock("@/lib/station-events", () => ({ STATION_APPOINTMENT_SELECT: {}, broadcastToStation: vi.fn() }));
vi.mock("@/lib/kennels", () => ({
  broadcastKennelBoard: vi.fn(),
  isWaitingUnplaced: () => false,
  placeInKennel: vi.fn(),
  releaseKennelForAppointment: async () => null,
}));
vi.mock("@/lib/rewards", () => ({ syncRewardForVisit: vi.fn() }));
vi.mock("@/lib/config", () => ({ getConfig: async () => ({ shopName: "Shop", shopPhone: null }) }));
vi.mock("@/lib/sms", () => ({ smsReadyForPickup: vi.fn(async () => undefined) }));
vi.mock("@/lib/voice", () => ({ voiceReadyForPickup: vi.fn(async () => undefined) }));
vi.mock("@/lib/email", () => ({
  sendReadyForPickup: vi.fn(async ({ pets }: { pets: string[] }) => {
    told.push(pets);
  }),
}));

const { changeAppointmentStatus } = await import("./appointment-status");

function visit(id: string, status: string, extra: Partial<Row> = {}): void {
  db.rows.set(id, {
    id,
    customerId: "c1",
    scheduledAt: new Date(),
    status,
    checkedInAt: null,
    completedAt: null,
    stationId: null,
    kennelId: null,
    history: [],
    ...extra,
  });
}

beforeEach(() => {
  db.rows.clear();
  told.length = 0;
});

describe("changeAppointmentStatus", () => {
  it("tells a household once, naming every dog, when its last two finish together", async () => {
    visit("Rex", "FINISHING");
    visit("Bo", "FINISHING");

    await Promise.all([
      changeAppointmentStatus({ appointmentId: "Rex", status: "COMPLETE" as never }),
      changeAppointmentStatus({ appointmentId: "Bo", status: "COMPLETE" as never }),
    ]);

    expect(told).toEqual([["Rex", "Bo"]]);
    expect(db.rows.get("Rex")!.status).toBe("READY_PICKUP");
    expect(db.rows.get("Bo")!.status).toBe("READY_PICKUP");
  });

  it("holds a finished dog while a sibling is still on the table", async () => {
    visit("Rex", "FINISHING");
    visit("Bo", "IN_PROGRESS");

    await changeAppointmentStatus({ appointmentId: "Rex", status: "COMPLETE" as never });

    expect(told).toEqual([]);
    expect(db.rows.get("Rex")!.status).toBe("COMPLETE");
  });

  it("sends nothing when ready-for-pickup is saved again", async () => {
    visit("Rex", "READY_PICKUP", { history: ["READY_PICKUP"] });

    await changeAppointmentStatus({ appointmentId: "Rex", status: "READY_PICKUP" as never });

    expect(told).toEqual([]);
  });

  it("stamps arrival once, and finishing on the first finished status", async () => {
    const arrived = new Date("2026-11-14T15:00:00Z");
    visit("Rex", "IN_PROGRESS", { checkedInAt: arrived });

    await changeAppointmentStatus({ appointmentId: "Rex", status: "CHECKED_IN" as never });
    expect(db.rows.get("Rex")!.checkedInAt).toBe(arrived);

    await changeAppointmentStatus({ appointmentId: "Rex", status: "READY_PICKUP" as never });
    const finished = db.rows.get("Rex")!.completedAt;
    expect(finished).toBeInstanceOf(Date);

    await changeAppointmentStatus({ appointmentId: "Rex", status: "PICKED_UP" as never });
    expect(db.rows.get("Rex")!.completedAt).toBe(finished);

    await changeAppointmentStatus({ appointmentId: "Rex", status: "IN_PROGRESS" as never });
    expect(db.rows.get("Rex")!.completedAt).toBeNull();
  });
});
