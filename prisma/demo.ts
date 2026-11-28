/**
 * Demo data for a throwaway test database.
 *
 * Generates a shop that has been open for a while: customers with pets, a few
 * groomers, and appointments spread from three months back to three weeks out,
 * with status history behind the finished ones. Run it against a TEST database
 * only — it creates rows, it does not upsert, and running it twice doubles
 * everything.
 *
 *   npm run db:demo          (uses DATABASE_URL)
 *
 * Deterministic: same seed, same shop, so a screenshot from yesterday still
 * matches. Pass a different seed as the first argument for a different shop.
 */
import {
  PrismaClient,
  Prisma,
  AppointmentStatus,
  StaffRole,
  type Staff,
  type VaccineRequirement,
} from "@prisma/client";
import bcrypt from "bcryptjs";
import { boardColumnFor } from "../lib/appointment-flow";
import { DEFAULT_ADMIN_EMAIL } from "../lib/branding";
import { shopDayKey } from "../lib/utils";

// ── refuse to run against a real shop ────────────────────────────────────────
// This file writes hundreds of fake customers and never cleans up. The only
// safe target is a scratch database, so the name has to say so. To point it
// somewhere else on purpose, set DEMO_ALLOW_DB to that database's exact name.
function assertScratchDatabase() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  const allowed = /(^|[_-])(test|demo|scratch|sandbox)([_-]|$)/i.test(name);
  if (allowed || name === process.env.DEMO_ALLOW_DB) return name;
  throw new Error(
    `Refusing to write demo data into "${name}" — it does not look like a test database.\n` +
      `Use \`npm run db:test:reset\` (builds gentlegroomer_test), or set DEMO_ALLOW_DB="${name}" if you really mean it.`
  );
}

let targetDatabase: string;
try {
  targetDatabase = assertScratchDatabase();
} catch (error) {
  console.error(`\n${(error as Error).message}\n`);
  process.exit(1);
}

const prisma = new PrismaClient();

// ── deterministic RNG ────────────────────────────────────────────────────────
// ponytail: mulberry32, plenty for demo data. Not for anything that matters.
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = rng(Number(process.argv[2]) || 20260825);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
const pickSome = <T,>(xs: readonly T[], n: number): T[] =>
  [...xs].sort(() => random() - 0.5).slice(0, n);
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const chance = (p: number) => random() < p;

// ── name pools ───────────────────────────────────────────────────────────────
const FIRST = ["Maria", "James", "Aisha", "Diego", "Chen", "Sarah", "Tom", "Priya", "Luis",
  "Hannah", "Marcus", "Nina", "Omar", "Grace", "Ethan", "Rosa", "Kai", "Beth", "Andre",
  "Leah", "Victor", "Dana", "Sam", "Ivy", "Noah", "Carla", "Pete", "Yuki", "Frank", "Mei"];
const LAST = ["Alvarez", "Bennett", "Cho", "Delgado", "Ellis", "Farah", "Gomez", "Hale",
  "Ito", "Jensen", "Kaur", "Lopez", "Moreno", "Nakamura", "Okafor", "Patel", "Quinn",
  "Reyes", "Silva", "Tran", "Ueda", "Vargas", "Walsh", "Xu", "Young", "Zhang"];
const DOG_NAMES = ["Biscuit", "Cooper", "Luna", "Bear", "Daisy", "Milo", "Sadie", "Tucker",
  "Bella", "Rocky", "Nala", "Finn", "Poppy", "Gus", "Willow", "Ziggy", "Maple", "Otis",
  "Juno", "Rusty", "Olive", "Bruno", "Pepper", "Scout", "Waffles"];
const CAT_NAMES = ["Mochi", "Simba", "Cleo", "Pumpkin", "Jasper", "Miso", "Nimbus", "Tofu"];
const DOG_BREEDS = ["Poodle", "Goldendoodle", "Golden Retriever", "German Shepherd",
  "Shih Tzu", "Yorkshire Terrier", "Labrador Retriever", "Australian Shepherd",
  "Schnauzer", "Maltese", "Border Collie", "Corgi", "Cockapoo"];
const CAT_BREEDS = ["Persian", "Domestic Shorthair", "Maine Coon", "Ragdoll"];
const STREETS = ["N Central Ave", "E Camelback Rd", "W Indian School Rd", "N 7th St",
  "E Thomas Rd", "N 24th St", "W Bethany Home Rd", "E Osborn Rd"];
const TEMPERAMENT = ["Nervous with the dryer, fine once it is off.", "Loves everybody.",
  "Does not like her feet touched.", "Settles best on the far table.",
  "Barky for the first ten minutes, then quiet.", "Older, needs breaks.", null, null];
const GROOMING_NOTES = ["Short on the body, leave the tail.", "Teddy bear face.",
  "Owner asks for a sanitary trim every visit.", "No clippers on the face — scissors only.",
  "Half inch all over.", null, null];
const HEALTH_FLAGS = [["elderly"], ["allergy:chicken"], ["reactive"], ["arthritis"], [], [], []];

// ── shop wall clock ──────────────────────────────────────────────────────────
// Phoenix does not observe DST, so a fixed +7 is correct all year. Anywhere
// else this would need a real timezone conversion.
/** The demo instance's own admin, for anyone handed a link to it. */
const DEMO_ADMIN_EMAIL = "admin@demo.com";
const DEMO_ADMIN_PASSWORD = "demopassword123";

const SHOP_UTC_OFFSET = 7;
function shopTime(daysFromToday: number, hour: number, minute = 0): Date {
  // Counted from the **shop's** date, not the server's. `getUTCDate()` rolls
  // over at 5pm Phoenix, so a demo generated in the evening put "today's" floor
  // on tomorrow -- and the dashboard, which asks `shopDayRange()` for today,
  // showed an empty shop for the rest of the night.
  const [year, month, day] = shopDayKey().split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + daysFromToday, hour + SHOP_UTC_OFFSET, minute));
}

/**
 * A tiny solid-colour PNG, so demo visits have photos without shipping
 * binaries in the repo. Nobody is looking at the image; the point is that the
 * strip, the owner's portal and the job aid all have something to render.
 */
function swatchPng(hue: number): Buffer {
  const png = (body: string) => Buffer.from(body, "base64");
  // 8x8 PNGs, one per hue bucket. Small enough to inline, real enough that a
  // browser renders them.
  const swatches = [
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mOYmWaMFTEMLQkA/ftMgRJZpicAAAAASUVORK5CYII=",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mM4c/UWVsQwtCQAA+qewewSRtMAAAAASUVORK5CYII=",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mPYNqsYK2IYWhIAHxxwwZB/KsQAAAAASUVORK5CYII=",
  ];
  return png(swatches[hue % swatches.length]);
}

/** Store a swatch as a Photo row and return its id. */
async function demoPhoto(hue: number): Promise<string> {
  const data = swatchPng(hue);
  const photo = await prisma.photo.create({
    data: { mimeType: "image/png", byteSize: data.byteLength, data },
  });
  return photo.id;
}

async function main() {
  const [config, services, stations, surcharges, documents] = await Promise.all([
    prisma.systemConfig.findUnique({ where: { id: "global" } }),
    prisma.service.findMany({ where: { isActive: true } }),
    prisma.station.findMany({ where: { isActive: true } }),
    prisma.surcharge.findMany({ where: { isActive: true } }),
    prisma.shopDocument.findMany({ where: { isActive: true }, select: { id: true, version: true } }),
  ]);
  if (!config || services.length === 0 || stations.length === 0) {
    throw new Error("Run `npm run db:seed` first — demo data builds on the catalog and stations.");
  }

  // A kennel bank, if the shop has none yet: kennels are stations too, and the
  // capacity screens have nothing to show without one.
  let kennelStation = stations.find((s) => s.role === "KENNEL");
  if (!kennelStation) {
    kennelStation = await prisma.station.create({
      data: { name: "Kennel Bank 1", role: "KENNEL", kennelRows: 6, kennelColumns: 8 },
    });
    await prisma.kennel.createMany({
      data: Array.from({ length: 6 }, (_, r) =>
        Array.from({ length: 8 }, (_, col) => ({
          stationId: kennelStation!.id,
          label: `${String.fromCharCode(65 + r)}${col + 1}`,
          row: r + 1,
          column: col + 1,
        }))
      ).flat(),
    });
  }
  const kennels = await prisma.kennel.findMany({ where: { stationId: kennelStation.id } });
  let freeKennels = [...kennels];

  const workStations = stations.filter((s) => s.role !== "KENNEL");
  const dogServices = services.filter((s) => s.species !== "CAT");
  const catServices = services.filter((s) => s.species !== "DOG");
  const addOns = services.filter((s) => s.walkInEligible);

  // One hash for everybody: bcrypt at cost 12 is the slowest thing here.
  const passwordHash = await bcrypt.hash("demo1234", 12);
  const demoAdminHash = await bcrypt.hash(DEMO_ADMIN_PASSWORD, 12);

  // ── the real shop's admins ─────────────────────────────────────────────────
  // Signing in to the test instance should take the same credentials as the
  // real one, so the admin accounts are mirrored across — email, password hash
  // and roles. Passwords diverge the moment either side is reset; that is the
  // point at which they are meant to.
  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  if (sourceUrl && sourceUrl !== process.env.DATABASE_URL) {
    const source = new PrismaClient({ datasources: { db: { url: sourceUrl } } });
    try {
      const admins = await source.staff.findMany({
        // Only working accounts: a deactivated manager must not get a live
        // login back on the test instance.
        where: { roles: { hasSome: ["ADMIN", "MANAGER"] }, isActive: true },
        select: { name: true, email: true, passwordHash: true, roles: true },
      });
      for (const admin of admins) {
        await prisma.staff.upsert({
          where: { email: admin.email },
          update: { passwordHash: admin.passwordHash, roles: admin.roles },
          create: admin,
        });
      }
      // The seed's first-boot account is only there because the test database
      // started empty. Once the real admins are here, it is a second password
      // to keep track of.
      // The seed used ADMIN_EMAIL when set, so that is the account to drop.
      const seedAdminEmail = process.env.ADMIN_EMAIL?.trim() || DEFAULT_ADMIN_EMAIL;
      if (admins.length > 0 && !admins.some((a) => a.email === seedAdminEmail)) {
        await prisma.staff.deleteMany({ where: { email: seedAdminEmail } });
      }
      console.log(`✓ mirrored ${admins.length} admin login(s) from the working database`);
    } catch (error) {
      console.warn(`⚠ could not read admins from SOURCE_DATABASE_URL: ${(error as Error).message}`);
    } finally {
      await source.$disconnect();
    }
  }

  // ── the demo's own admin ───────────────────────────────────────────────────
  // A fixed login for whoever is looking at the demo, independent of the real
  // shop's mirrored accounts above. The password is published in this file and
  // in the console line below, so it is only ever safe because `demo.ts`
  // refuses to run against a database that is not named test/demo/scratch/
  // sandbox — see the guard at the top. Never seed this into a real shop.
  await prisma.staff.upsert({
    where: { email: DEMO_ADMIN_EMAIL },
    update: { passwordHash: demoAdminHash, roles: ["ADMIN"], isActive: true },
    create: { name: "Demo Admin", email: DEMO_ADMIN_EMAIL, passwordHash: demoAdminHash, roles: ["ADMIN"] },
  });

  // ── staff ──────────────────────────────────────────────────────────────────
  const groomerSpecs: { name: string; roles: StaffRole[] }[] = [
    { name: "Rosa Delgado", roles: ["MANAGER", "GROOMER"] },
    { name: "Danny Kim", roles: ["GROOMER"] },
    { name: "Alice Moreau", roles: ["GROOMER", "BATHER"] },
    { name: "Theo Banks", roles: ["BATHER"] },
  ];
  const groomers: Staff[] = [];
  for (const [i, spec] of groomerSpecs.entries()) {
    const email = `${spec.name.split(" ")[0].toLowerCase()}@demo.test`;
    groomers.push(
      await prisma.staff.upsert({
        where: { email },
        update: {},
        create: {
          name: spec.name,
          email,
          passwordHash,
          roles: spec.roles,
          commissionPercent: pick([40, 45, 50]),
          defaultStationId: workStations[i % workStations.length]?.id,
          presence: i < 2 ? "READY" : "OFF_SHIFT",
        },
      })
    );
  }

  // A schedule for this week, so /staff/schedule has something on it.
  for (const staff of groomers) {
    for (let d = -2; d <= 4; d++) {
      if (chance(0.15)) continue; // a day off
      await prisma.staffShift.create({
        data: { staffId: staff.id, startsAt: shopTime(d, 8), endsAt: shopTime(d, 17) },
      });
    }
  }

  // ── a legacy rate, so the pricing-tier paths have data ─────────────────────
  const tier = await prisma.pricingTier.upsert({
    where: { name: "Legacy 2015" },
    update: {},
    create: {
      name: "Legacy 2015",
      discountKind: "PERCENT",
      discountPercent: 15,
      note: "Customers from before the 2015 price rise.",
    },
  });

  // ── what the shop checks ───────────────────────────────────────────────────
  // Three rows, so the gate has something to read. A shop that checks nothing
  // has no rows and no gate -- which is why this is data rather than a flag.
  const requirements: VaccineRequirement[] = [];
  for (const spec of [
    { name: "Rabies", species: "DOG" as const, sortOrder: 0 },
    { name: "Bordetella", species: "DOG" as const, sortOrder: 1 },
    { name: "Rabies", species: "CAT" as const, sortOrder: 0 },
  ]) {
    requirements.push(
      await prisma.vaccineRequirement.upsert({
        where: { name_species: { name: spec.name, species: spec.species } },
        update: {},
        create: spec,
      })
    );
  }

  /**
   * A spread of vaccination records for one pet, so every level on the badge
   * appears somewhere on the demo floor: current, expiring inside the month,
   * lapsed, a record with no expiry, and nothing on file at all.
   */
  const vaccinationsFor = (petId: string, species: "DOG" | "CAT") =>
    requirements
      .filter((requirement) => requirement.species === species)
      .flatMap((requirement) => {
        const roll = Math.random();
        if (roll < 0.1) return []; // nothing on file
        return [
          {
            petId,
            requirementId: requirement.id,
            // Rabies runs three years, bordetella one -- an expiry per record
            // is the reason these are rows rather than one date on the pet.
            expiresOn:
              roll < 0.16
                ? null
                : roll < 0.28
                  ? shopTime(-int(1, 200), 12)
                  : roll < 0.4
                    ? shopTime(int(1, 30), 12)
                    : shopTime(int(60, requirement.name === "Rabies" ? 1095 : 365), 12),
            note: roll < 0.16 ? "Proof seen at the counter, no date recorded." : null,
            verifiedById: pick(groomers).id,
          },
        ];
      });

  /**
   * Stand the pet at a station that matches the stage it is at. A pet waiting
   * to be started or waiting for its owner holds no station, same rule the
   * floor board applies on a drop.
   *
   * Each station is handed out **once**. A groom table physically holds one pet
   * -- `stationCapacity()` says so and every assignment path in the app
   * enforces it -- so picking one at random stacked ten pets onto Table 1 and
   * showed a floor the app itself would refuse to create.
   */
  const freeWork = new Map<string, string[]>();
  for (const station of workStations) {
    freeWork.set(station.role, [...(freeWork.get(station.role) ?? []), station.id]);
  }

  /**
   * Which station a stage stands at is `BOARD_COLUMNS`' answer, not a second
   * copy of it. The copy that used to live here disagreed with the board --
   * it put a pet `IN_PROGRESS` on a groom table, where the board calls that
   * stage Bath -- so the demo shop never used its bathing station at all.
   */
  const atStation = (status: AppointmentStatus) =>
    boardColumnFor(status)?.stationRole ?? null;

  const claimStation = (status: AppointmentStatus) => {
    const role = atStation(status);
    if (!role) return null;
    // A shop with no station for the stage does that work at the groom table.
    return freeWork.get(role)?.pop() ?? freeWork.get("GROOMER")?.pop() ?? null;
  };

  /**
   * Hand out a door to a pet that is in the shop, while doors last. A pet with
   * no station always gets one -- the app never leaves a waiting pet nowhere.
   */
  const kennelFor = (status: AppointmentStatus, stationId: string | null) =>
    (inShop(status) || status === "COMPLETE" || status === "READY_PICKUP") &&
    (stationId === null || chance(0.6))
      ? freeKennels.pop()?.id ?? null
      : null;

  // ── customers, pets, visits ────────────────────────────────────────────────
  const CUSTOMERS = Number(process.env.DEMO_CUSTOMERS) || 120;
  let petCount = 0;
  let apptCount = 0;

  for (let c = 0; c < CUSTOMERS; c++) {
    const firstName = FIRST[c % FIRST.length];
    const lastName = LAST[Math.floor(c / FIRST.length) % LAST.length];
    const preferred = chance(0.6) ? pick(groomers) : null;

    const customer = await prisma.customer.create({
      data: {
        firstName,
        lastName,
        email: `${firstName}.${lastName}${c}@demo.test`.toLowerCase(),
        phone: `602-555-${String(1000 + c * 13).slice(0, 4)}`,
        passwordHash,
        address: `${int(100, 9999)} ${pick(STREETS)}, Phoenix, AZ 850${int(10, 45)}`,
        preferredStaffId: preferred?.id,
        pricingTierId: chance(0.15) ? tier.id : null,
        pricingNotes: chance(0.1) ? "Long-time customer — honours the old rate." : null,
        alternateContacts: chance(0.4)
          ? {
              create: pickSome(FIRST, int(1, 2)).map((name) => ({
                name: `${name} ${lastName}`,
                phone: `602-555-${int(1000, 9999)}`,
              })),
            }
          : undefined,
      },
    });

    // The documents they signed, so the portal does not stop them at the door.
    if (documents.length > 0) {
      await prisma.documentAcceptance.createMany({
        data: documents.map((document) => ({
          customerId: customer.id,
          documentId: document.id,
          version: document.version,
          signedName: `${customer.firstName} ${customer.lastName}`,
        })),
      });
    }

    for (let p = 0; p < (chance(0.3) ? 2 : 1); p++) {
      const isCat = chance(0.2);
      const pet = await prisma.pet.create({
        data: {
          customerId: customer.id,
          name: pick(isCat ? CAT_NAMES : DOG_NAMES),
          species: isCat ? "CAT" : "DOG",
          sex: pick(["MALE", "FEMALE"] as const),
          breed: pick(isCat ? CAT_BREEDS : DOG_BREEDS),
          dateOfBirth: shopTime(-int(365, 4380), 12),
          weightLbs: isCat ? int(6, 18) : int(8, 95),
          coatType: pick(["SHORT", "LONG", "CURLY", "DOUBLE", "WIRE"] as const),
          temperamentNotes: pick(TEMPERAMENT),
          groomingNotes: pick(GROOMING_NOTES),
          healthFlags: pick(HEALTH_FLAGS),
          hasBiteHistory: chance(0.06),
          // Most households give the shop a practice; some never do.
          ...(chance(0.75)
            ? {
                vetName: pick([
                  "Camelback Animal Clinic",
                  "Desert Paws Veterinary",
                  "North Valley Animal Hospital",
                  "Dr. Ramirez, Sunrise Vet",
                ]),
                vetPhone: `(602) 555-0${int(100, 199)}`,
              }
            : {}),
        },
      });
      petCount++;

      await prisma.petVaccination.createMany({
        data: vaccinationsFor(pet.id, isCat ? "CAT" : "DOG"),
      });

      // Visit history: roughly every 6-10 weeks back through the last nine
      // months, plus bookings on the books ahead. Every pet spans well over 90
      // days, so cadence, rebooking and no-show patterns have something to read.
      // One gap per pet rather than a fresh one per step: a household that
      // comes in every seven weeks comes in every seven weeks. Re-rolling it
      // each time makes a cadence nothing can be read off, and the rebooking
      // list, the demand forecast and the slot offers all key off that number.
      const gap = int(42, 70);
      const days: number[] = [];
      for (let d = -int(3, 20); d > -270; d -= gap) days.push(d);
      if (chance(0.7)) days.push(int(1, 21));
      if (chance(0.35)) days.push(int(22, 60));
      if (c < 40 && p === 0) days.push(0);

      for (const day of days) {
        const pool = isCat ? catServices : dogServices;
        const chosen = [pick(pool.filter((s) => !s.walkInEligible) ?? pool) ?? pick(pool)];
        if (chance(0.4)) chosen.push(pick(addOns));
        const lines = chosen
          .filter((s, i, all) => all.findIndex((x) => x.id === s.id) === i)
          .map((service, i) => ({
            serviceId: service.id,
            serviceType: service.type,
            priceCents:
              service.priceFlatCents ??
              service.priceSmallCents ??
              service.priceMediumCents ??
              null,
            sortOrder: i,
          }));
        const duration = chosen.reduce((sum, s) => sum + (s.durationMins ?? 60), 0);
        const groomer = preferred ?? pick(groomers);
        const scheduledAt = shopTime(day, int(8, 15), pick([0, 30]));
        let status = day === 0 ? reachedBy(statusFor(day), scheduledAt, duration) : statusFor(day);
        // Every table is taken. The pet is waiting for one rather than sharing
        // it -- which is what a genuinely busy morning looks like.
        const stationId = claimStation(status);
        if (stationId === null && atStation(status)) status = "CHECKED_IN";
        const kennelId = kennelFor(status, stationId);

        const appointment = await prisma.appointment.create({
          data: {
            customerId: customer.id,
            petId: pet.id,
            scheduledAt,
            appointmentType: chance(0.15) ? "WALK_IN" : "APPOINTMENT",
            status,
            serviceType: lines[0].serviceType,
            durationMins: duration,
            needsKennel: chance(0.5),
            staffId: status === "SCHEDULED" ? (chance(0.5) ? groomer.id : null) : groomer.id,
            stationId,
            checkedInAt: status === "SCHEDULED" ? null : scheduledAt,
            completedAt: finished(status) ? new Date(+scheduledAt + duration * 60_000) : null,
            visitNotes: chance(0.2) ? "Owner called ahead — running late." : null,
            // What the coat was actually taken to, on most finished visits —
            // the thing the next groomer reads before picking up a clipper.
            ...(finished(status) && chance(0.7)
              ? {
                  groomBlade: pick(["#4F", "#5F", "#7F", "#10", "Snap-on combs"]),
                  groomShampoo: pick(["Oatmeal", "Hypoallergenic", "Deshedding", "Medicated"]),
                  groomRecordNotes: chance(0.4) ? "Head left long, feet scissored." : null,
                }
              : {}),
            kennelId,
            kenneledAt: kennelId ? scheduledAt : null,
            services: { create: lines },
            statusHistory: { create: historyFor(status, scheduledAt, groomer.id) },
          },
        });
        apptCount++;

        // A punch for every finished visit. Normally syncRewardForVisit() does
        // this from changeAppointmentStatus(); demo rows are written straight in.
        if (finished(status)) {
          await prisma.rewardEarning.create({
            data: {
              customerId: customer.id,
              appointmentId: appointment.id,
              earnedAt: appointment.completedAt ?? scheduledAt,
            },
          });
        }

        // Before and after on most finished visits, and now and then the
        // matting that explains why a coat came off. The after is the one the
        // owner is shown; the issue photo is the shop's own record.
        if (finished(status) && chance(0.6)) {
          await prisma.visitPhoto.create({
            data: {
              appointmentId: appointment.id,
              photoId: await demoPhoto(0),
              kind: "BEFORE",
              caption: "As they arrived.",
              takenById: groomer.id,
              createdAt: scheduledAt,
            },
          });
          await prisma.visitPhoto.create({
            data: {
              appointmentId: appointment.id,
              photoId: await demoPhoto(1),
              kind: "AFTER",
              caption: pick(["Finished.", "Teddy head, tight body.", "Shaved down, feet tidied."]),
              ownerVisible: true,
              takenById: groomer.id,
              createdAt: appointment.completedAt ?? scheduledAt,
            },
          });
          if (chance(0.25)) {
            await prisma.visitPhoto.create({
              data: {
                appointmentId: appointment.id,
                photoId: await demoPhoto(2),
                kind: "ISSUE",
                caption: pick([
                  "Matting behind both ears — had to come off.",
                  "Pelted through the chest.",
                  "Split nail, front left.",
                ]),
                takenById: groomer.id,
                createdAt: scheduledAt,
              },
            });
          }
        }

        /*
         * The counter. A fee on the coats that needed one, then what the
         * terminal took -- mostly the lot, now and then a part payment so the
         * "still owing" list on /staff/payments is not empty on a demo.
         */
        if (finished(status) && surcharges.length > 0) {
          const listCents = lines.reduce((sum, line) => sum + (line.priceCents ?? 0), 0);
          let extraCents = 0;
          if (chance(0.22)) {
            const surcharge = pick(surcharges);
            // In the shop's own $10 steps, inside the published range.
            const steps = int(1, Math.max(1, Math.floor(((surcharge.maxCents ?? 4000) - (surcharge.minCents ?? 1500)) / 1000)));
            extraCents = (surcharge.minCents ?? 1500) + steps * 1000;
            await prisma.appointmentSurcharge.create({
              data: {
                appointmentId: appointment.id,
                surchargeId: surcharge.id,
                label: surcharge.label,
                amountCents: extraCents,
                note: chance(0.6) ? "Found on the table, owner told before it came off." : null,
                addedById: groomer.id,
                createdAt: scheduledAt,
              },
            });
          }

          const dueCents = Math.max(
            0,
            listCents + extraCents - (appointment.pricingDiscountCents ?? 0)
          );
          if (dueCents > 0 && chance(0.92)) {
            // A part payment on a few, so a balance exists to chase.
            const part = chance(0.08);
            const method = pick(["CARD", "CARD", "CARD", "CASH", "CHECK"] as const);
            const tipCents = method === "CHECK" || !chance(0.55) ? 0 : int(1, 8) * 500;
            await prisma.payment.create({
              data: {
                appointmentId: appointment.id,
                method,
                amountCents: (part ? Math.round(dueCents / 2) : dueCents) + tipCents,
                tipCents,
                reference: method === "CARD" ? `CLV${int(100000, 999999)}` : null,
                takenById: groomer.id,
                takenAt: appointment.completedAt ?? scheduledAt,
              },
            });
          }
        }

        if (chance(0.05)) {
          await prisma.visitEvent.create({
            data: {
              appointmentId: appointment.id,
              eventType: pick(["REWASH", "MATTING_FOUND", "INJURY", "BEHAVIORAL", "OTHER"] as const),
              occurredAt: scheduledAt,
              note: "Logged by the groomer during the visit.",
              loggedById: groomer.id,
            },
          });
        }

        // Something the groomer noticed on the pet and passed on. Marked for
        // the owner, which is what puts it in the ready-for-pickup message.
        if (chance(0.08)) {
          await prisma.visitEvent.create({
            data: {
              appointmentId: appointment.id,
              eventType: "HEALTH_FINDING",
              occurredAt: scheduledAt,
              note: pick([
                "Right ear was red and smelled yeasty — worth a vet's look.",
                "Small lump on the left flank, about pea-sized. Not new to the owner.",
                "Flea dirt through the rump. Treated coat, told the owner.",
                "Both dew claws had grown into the pad side. Trimmed back carefully.",
              ]),
              ownerVisible: true,
              loggedById: groomer.id,
            },
          });
        }
      }
    }
  }

  // Live offers, so the pricing page and the counter script have something on
  // them. Tied to one service each, as every promotion is.
  const promoted = services.slice(0, 2);
  for (const [i, service] of promoted.entries()) {
    await prisma.promotion.create({
      data: {
        serviceId: service.id,
        title: `${service.name} — $10 off this month`,
        body: `Ten dollars off every ${service.name.toLowerCase()} booked this month.`,
        code: i === 0 ? "FRESH10" : null,
        startsAt: shopTime(-7, 0),
        endsAt: shopTime(21, 0),
        sortOrder: (i + 1) * 10,
      },
    });
  }

  // Everything the shop would have typed about itself.
  //
  // A demo exists to be looked at, and this app hides what is unset on
  // purpose — no address is no map, no flag is no section — so a half-filled
  // config demonstrates the emptiness rather than the feature. Every flag is
  // on and every identity field carries a value, which is also how a reviewer
  // spots a broken surface: nothing is missing because nothing was typed.
  //
  // The domain is `.test`, reserved by RFC 6761 and resolvable nowhere, so
  // canonicals and emails from a demo cannot point at anyone's real shop. The
  // Twilio credentials are the same kind of fiction — they let the screens
  // that gate on "configured" render, and a send against them simply fails.
  await prisma.systemConfig.update({
    where: { id: "global" },
    data: {
      // A name a shop would actually trade under — "Your Grooming Shop" is the
      // first-boot placeholder, and it reads as unconfigured on every screen.
      shopName: "Copper Paw Pet Grooming",
      shopTagline: "Gentle grooming, one pet at a time.",
      shopPhone: "(602) 555-0142",
      shopEmail: "hello@gentlegroomer.test",
      // A real building, so Nominatim places it and the maps have something
      // to draw. The unit number is deliberate: `stripUnit()` is what makes
      // this address resolve, and a demo should exercise that.
      shopAddress: "8911 N Central Ave #104, Phoenix, AZ 85020",
      shopWebsite: "https://gentlegroomer.test",
      featureTestimonials: true,
      featureSmsNotify: true,
      featureVoiceCalls: true,
      featureRewards: true,
      featureDailyDigest: true,
      featureSlotOffers: true,
      contactRecipient: "hello@gentlegroomer.test",
      emailFromAddress: "no-reply@gentlegroomer.test",
      twilioAccountSid: "ACdemo00000000000000000000000000",
      twilioAuthToken: "demo-token-not-a-real-credential",
      twilioFromNumber: "+16025550142",
      seoGoogleVerification: "demo-google-site-verification-token",
      seoKeywords: "pet grooming, dog grooming, cat grooming, phoenix",
      seoSocialTagline: "Patient grooming for nervous pets.",
    },
  });

  // The questions the shop answers on the phone all day, which is what the
  // public FAQ and its `FAQPage` markup are built from.
  await prisma.faqItem.createMany({
    data: [
      { question: "How long does a full groom take?", answer: "Most dogs are with us two to four hours, depending on coat and temperament. We never rush a pet to hit a clock, and we ring you if a groom is running long.", sortOrder: 10 },
      { question: "Do you take walk-ins?", answer: "Yes, during our walk-in hours. Appointments come first, so a walk-in waits for the next free table — ring ahead and we will tell you how the day looks.", sortOrder: 20 },
      { question: "What if my pet is nervous or elderly?", answer: "Tell us when you book. We give nervous and senior pets longer slots, more breaks, and the quietest table we have free.", sortOrder: 30 },
      { question: "What do you need from me on the first visit?", answer: "Vaccination records, your vet's number, and anything you know about how your pet handles grooming. We will ask you to sign our paperwork before the first groom.", sortOrder: 40 },
      { question: "Will you shave my dog if the coat is matted?", answer: "Only after we have rung you. A badly matted coat sometimes cannot be brushed out safely, but the decision is yours and we record what we did either way.", sortOrder: 50 },
    ],
  });

  // One page override, so the marketing screen shows both states: a row the
  // shop has written, and the derived line everywhere else.
  await prisma.seoPage.create({
    data: {
      path: "/about",
      title: "About our shop — patient grooming in Phoenix",
      description: "Meet the groomers, see how we work, and find out why nervous pets settle with us.",
    },
  });

  const approvedAt = shopTime(-30, 12);
  await prisma.testimonial.createMany({
    data: [
      {
        quote:
          "They took their time with a dog who hates being handled. She walked out looking brand new and she was not shaking.",
        author: "Maria R.",
        petName: "Bailey",
        rating: 5,
        sortOrder: 10,
        approvedAt,
      },
      {
        quote:
          "Ten years of matted winter coat and they sorted it without shaving him to the skin. They rang me first to ask.",
        author: "Dan K.",
        petName: "Rufus",
        rating: 5,
        sortOrder: 20,
        approvedAt,
      },
      {
        quote: "Booked online at nine, picked her up at two, and they texted the moment she was ready.",
        author: "Priya S.",
        petName: "Mochi",
        rating: 4,
        sortOrder: 30,
        approvedAt,
      },
    ],
  });

  // One waiting to be read, so the queue on /admin/testimonials is not empty
  // on a fresh demo — that band is the half of the screen worth seeing.
  const reviewer = await prisma.customer.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, firstName: true, lastName: true, pets: { select: { name: true }, take: 1 } },
  });
  if (reviewer) {
    await prisma.testimonial.create({
      data: {
        quote:
          "Second time here and they remembered how he likes the dryer kept off his face. Small thing, but it is why we keep coming back.",
        author: `${reviewer.firstName} ${reviewer.lastName.charAt(0)}.`,
        petName: reviewer.pets[0]?.name ?? null,
        rating: 5,
        customerId: reviewer.id,
        // approvedAt null: this is the one a manager has not read.
      },
    });
  }

  console.log(`✅ ${CUSTOMERS} customers, ${petCount} pets, ${apptCount} appointments, ${groomers.length} staff`);
  console.log(`   Written to "${targetDatabase}". Every demo login is password \`demo1234\`.`);
  console.log(`   Demo admin: ${DEMO_ADMIN_EMAIL} / ${DEMO_ADMIN_PASSWORD}`);
}

/** Past visits are done, today's are mid-groom, future ones are on the books. */
function statusFor(day: number): AppointmentStatus {
  // A few of next week's bookings have been called off. That hole in the diary
  // is what the slot-offer job exists to fill, and with every future visit
  // SCHEDULED the demo shop never had one to show.
  if (day > 0) return chance(0.04) ? "CANCELLED" : "SCHEDULED";
  if (day === 0) {
    // Weighted towards a busy floor: most of today's pets are already in.
    return pick(["CHECKED_IN", "CHECKED_IN", "IN_PROGRESS", "IN_PROGRESS", "IN_PROGRESS",
      "DRYING", "DRYING", "FINISHING", "FINISHING", "COMPLETE", "READY_PICKUP",
      "READY_PICKUP", "PICKED_UP", "SCHEDULED"] as const);
  }
  if (chance(0.06)) return "NO_SHOW";
  if (chance(0.05)) return "CANCELLED";
  return "PICKED_UP";
}

const inShop = (s: AppointmentStatus) =>
  (["CHECKED_IN", "IN_PROGRESS", "DRYING", "FINISHING"] as AppointmentStatus[]).includes(s);
const finished = (s: AppointmentStatus) =>
  (["COMPLETE", "READY_PICKUP", "PICKED_UP"] as AppointmentStatus[]).includes(s);

const FLOW: AppointmentStatus[] = ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS", "DRYING",
  "FINISHING", "COMPLETE", "READY_PICKUP", "PICKED_UP"];
/** How far apart `historyFor()` spaces a visit's steps. */
const STEP_MS = 20 * 60_000;

/**
 * As far along as the clock allows a visit booked for `start` to have got.
 * Its trail steps every `STEP_MS` and the groom finishes after its booked
 * duration, so a later status would record a check-in, a start or a finish
 * that has not happened yet -- and every timer on the floor reads those.
 */
function reachedBy(status: AppointmentStatus, start: Date, durationMins: number, now = new Date()) {
  let index = Math.min(FLOW.indexOf(status), Math.floor((+now - +start) / STEP_MS));
  if (+start + durationMins * 60_000 > +now) index = Math.min(index, FLOW.indexOf("FINISHING"));
  return FLOW[Math.max(index, 0)];
}

/** The trail a visit leaves behind: every status it passed through, in order. */
function historyFor(status: AppointmentStatus, start: Date, staffId: string) {
  const upTo = FLOW.indexOf(status);
  const path = upTo >= 0 ? FLOW.slice(0, upTo + 1) : ["SCHEDULED" as AppointmentStatus, status];
  return path.map((s, i) => ({
    status: s,
    changedAt: new Date(+start + i * STEP_MS),
    changedById: s === "SCHEDULED" ? null : staffId,
  })) satisfies Prisma.AppointmentStatusHistoryCreateWithoutAppointmentInput[];
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
