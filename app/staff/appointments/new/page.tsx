import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { PageShell, PageSection, SubmitButton } from "@/components/ui";
import CustomerPetFields from "../CustomerPetFields";
import { AppointmentType, CoatType, PetSex, Species } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { capacityConflicts, kennelAvailableFor } from "@/lib/kennels";
import { formatShopDate, formatShopTime24, shopDayKey, shopDayRange } from "@/lib/utils";
import { FINISHED_STATUSES } from "@/lib/analytics";
import { shopDateTimeLocal } from "@/lib/shop-time";
import { getServiceOptions } from "@/lib/appointment-services";
import { createAppointment } from "@/lib/create-appointment";
import { getConfig } from "@/lib/config";
import { checksForPet } from "@/lib/vaccinations";
import { missedVisitMessage, recentMissedVisits } from "@/lib/no-show";
import { VaccinationWarning } from "@/components/Vaccinations";

// Screen readers announce the title first; without one every page in the
// app reads as the same document (WCAG 2.4.2).
export const metadata = { title: "New Appointment" };

interface PageProps {
  searchParams: Promise<{ customerId?: string; petId?: string; redoOf?: string; error?: string }>;
}

export default async function NewStaffAppointmentPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const session = await auth();
  if (!session || session.user.userType !== "staff") {
    redirect("/login");
  }

  const { customerId, petId, redoOf, error } = searchParams;

  // "Book a redo" on a finished visit lands here. Only a finished visit of
  // this pet can be redone; anything else is ignored rather than refused.
  const redoOriginal =
    redoOf && petId
      ? await prisma.appointment.findFirst({
          where: { id: redoOf, petId, status: { in: FINISHED_STATUSES } },
          select: { id: true, scheduledAt: true, pet: { select: { name: true } } },
        })
      : null;

  const [customers, pets, serviceOptions] = await Promise.all([
    prisma.customer.findMany({
      where: { isActive: true },
      orderBy: { lastName: "asc" },
    }),
    prisma.pet.findMany({
      where: { isActive: true },
      select: { id: true, name: true, customerId: true, species: true },
      orderBy: { name: "asc" },
    }),
    getServiceOptions(),
  ]);

  /*
   * Shots, for a booking started from a pet's own page. The picker below is
   * client-side, so a pet chosen from the dropdown is not checked until the
   * visit exists -- the visit screen carries the same warning. Staff are never
   * refused either way: somebody at the counter with a certificate in their
   * hand is not an exception to code for.
   */
  const bookingConfig = await getConfig();
  const vaccinationChecks = petId ? await checksForPet(petId, bookingConfig) : [];
  const vaccinationPet = petId ? pets.find((pet) => pet.id === petId)?.name : undefined;

  /*
   * Misses, for a booking started from a customer's own page. Same slot and
   * same bargain as the shots above: the counter is told what it may charge,
   * never stopped from booking. A customer picked from the dropdown below is
   * client-side, so there is nobody to check until the visit exists.
   */
  const missed = customerId ? await recentMissedVisits(customerId) : null;

  // Default datetime: next full hour, at least 1 hour from now. The input is
  // shop wall clock, so it is formatted in the shop's time zone — getTimezoneOffset()
  // is the server's, which is UTC in production.
  const defaultDt = new Date(new Date().getTime() + 60 * 60 * 1000);
  defaultDt.setMinutes(0, 0, 0);
  const defaultDtLocal = `${shopDayKey(defaultDt)}T${formatShopTime24(defaultDt)}`;

  async function createStaffAppointment(formData: FormData) {
    "use server";

    const session = await auth();
    if (!session || session.user.userType !== "staff") redirect("/login");

    const scheduledAt = formData.get("scheduledAt") as string;
    const appointmentType = formData.get("appointmentType") as string;

    const visitNotes = (formData.get("visitNotes") as string) || null;

    const field = (name: string) => ((formData.get(name) as string | null) ?? "").trim();

    // A refusal comes back to the form with its reason, not the generic error
    // page. Whatever was already picked rides along so it is not lost.
    const fail = (message: string, keep: { customerId?: string; petId?: string } = {}): never => {
      const query = new URLSearchParams({ error: message });
      const keepCustomer = keep.customerId ?? (formData.get("customerMode") === "new" ? "" : field("customerId"));
      const keepPet = keep.petId ?? (formData.get("petMode") === "new" ? "" : field("petId"));
      if (keepCustomer) query.set("customerId", keepCustomer);
      if (keepPet) query.set("petId", keepPet);
      if (field("redoOfId")) query.set("redoOf", field("redoOfId"));
      redirect(`/staff/appointments/new?${query}`);
    };

    if (!appointmentType) fail("Pick a visit type");

    // Booking a pet that is standing at the counter should not require typing
    // a time: an empty field is stamped with the moment the record is saved.
    // The field carries shop wall clock. Reading it with `new Date` would read
    // it in the server's zone, which is UTC in production.
    const scheduledFor = (scheduledAt ? shopDateTimeLocal(scheduledAt) : new Date()) ?? fail("That date and time could not be read");

    // Everything is checked before anything is written: a new owner created
    // ahead of a refused pet was left behind, and the retry then said the
    // email was taken.
    const newCustomer = formData.get("customerMode") === "new";
    const newPet = formData.get("petMode") === "new";

    const firstName = field("newCustomerFirstName");
    const lastName = field("newCustomerLastName");
    const email = field("newCustomerEmail").toLowerCase();
    const password = field("newCustomerPassword");
    if (newCustomer) {
      // Counter staff often book someone who has never been in, so registering
      // the owner and the pet is part of the booking.
      if (!firstName || !lastName || !email) fail("New customers need a first name, last name and email");
      if (password && password.length < 8) fail("Portal passwords must be at least 8 characters");
      if (await prisma.customer.findUnique({ where: { email } })) fail("A customer already uses that email address");
    } else if (!field("customerId")) {
      fail("Pick a customer");
    }

    const petName = field("newPetName");
    const weightRaw = field("newPetWeightLbs");
    const weightLbs = weightRaw ? Number(weightRaw) : null;
    if (newPet) {
      if (!petName) fail("The new pet needs a name");
      if (weightLbs != null && (!Number.isFinite(weightLbs) || weightLbs <= 0)) fail("Weight has to be a positive number");
    } else {
      if (!field("petId")) fail("Pick a pet");
      // The pet must belong to the customer the appointment is being booked for.
      if (newCustomer) fail("A new customer needs a new pet");
      const owned = await prisma.pet.findFirst({ where: { id: field("petId"), customerId: field("customerId") } });
      if (!owned) fail("That pet belongs to a different customer");
    }

    // A redo books against the visit it fixes, which is what charges the
    // error to that visit's groomer. Re-checked here: the field is posted.
    const redoOfId = field("redoOfId");
    if (redoOfId) {
      const original = newPet
        ? null
        : await prisma.appointment.findFirst({
            where: { id: redoOfId, petId: field("petId"), status: { in: FINISHED_STATUSES } },
            select: { id: true },
          });
      if (!original) fail("A redo has to be of a finished visit of the same pet");
    }

    // One visit, one or more services. The first pick is the primary service,
    // and the duration is their sum — both resolved by `createAppointment`.
    const serviceIds = formData.getAll("serviceIds").map((value) => String(value));
    if (serviceIds.length === 0) fail("Select at least one service");

    // Every visit needs a kennel, so the day cannot promise more kennels than
    // the shop has.
    const { start, end } = shopDayRange(scheduledFor);
    const availability = await kennelAvailableFor(start, end);
    if (!availability.ok) {
      const conflicts = await capacityConflicts(start, end);
      const held = conflicts.overstaying.length;
      fail(
        `Every kennel is spoken for that day (${availability.committed}/${availability.capacity})` +
          (held > 0
            ? ` — ${held} pet${held === 1 ? " is" : "s are"} waiting to be collected. Chase the pickups.`
            : ".")
      );
    }

    // The owner and the pet land together or not at all.
    const speciesRaw = field("newPetSpecies");
    const coatRaw = field("newPetCoatType");
    const sexRaw = field("newPetSex");
    // No password means no portal sign-in: store an unusable random hash
    // rather than something guessable.
    const passwordHash = newCustomer ? await bcrypt.hash(password || randomBytes(32).toString("hex"), 12) : null;
    const { customerId, petId } = await prisma.$transaction(async (tx) => {
      const customerId = passwordHash
        ? (
            await tx.customer.create({
              data: { firstName, lastName, email, phone: field("newCustomerPhone") || null, passwordHash },
            })
          ).id
        : field("customerId");
      const petId = newPet
        ? (
            await tx.pet.create({
              data: {
                customerId,
                name: petName,
                species: Object.values(Species).includes(speciesRaw as Species) ? (speciesRaw as Species) : Species.DOG,
                sex: Object.values(PetSex).includes(sexRaw as PetSex) ? (sexRaw as PetSex) : PetSex.UNKNOWN,
                breed: field("newPetBreed") || null,
                weightLbs,
                coatType: Object.values(CoatType).includes(coatRaw as CoatType) ? (coatRaw as CoatType) : null,
                groomingNotes: field("newPetGroomingNotes") || null,
              },
            })
          ).id
        : field("petId");
      return { customerId, petId };
    });

    // One place creates an Appointment. The groomer and station are derived
    // there (a customer's preferred groomer, and that groomer's own table), as
    // is the rate snapshot. `enforceCustomerRules: false` is what makes this
    // the staff path: no lead time, no booking window — those are promises
    // made to customers, not rules about the shop's own diary. The kennel is
    // checked above instead, with a message that names the pets holding one.
    const result = await createAppointment({
      customerId,
      petId,
      scheduledAt: scheduledFor,
      serviceIds,
      appointmentType: appointmentType as AppointmentType,
      visitNotes,
      enforceCustomerRules: false,
      changedById: session.user.id,
      note: "Appointment created by staff",
      redoOfId: redoOfId || null,
    });
    // The owner and pet now exist, so a retry picks them rather than typing
    // them in again.
    if (!result.ok) fail(result.message, { customerId, petId });

    redirect("/staff/appointments");
  }

  return (
    <PageShell
      back={{ href: "/staff/appointments", label: "Back to Appointments" }}
      title="New Appointment"
      className="max-w-2xl mx-auto w-full flex-none"
    >
      <PageSection>
        {error && (
          <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800">
            {error}
          </div>
        )}
        <form action={createStaffAppointment} className="space-y-3">
          {vaccinationChecks.some((check) => check.level !== "current") && (
            <VaccinationWarning checks={vaccinationChecks} petName={vaccinationPet} />
          )}

          {redoOriginal && (
            <p className="rounded-lg border border-well-line bg-well px-3 py-2 text-sm text-stone-700">
              <input type="hidden" name="redoOfId" value={redoOriginal.id} />
              Redo of {redoOriginal.pet.name}&rsquo;s {formatShopDate(redoOriginal.scheduledAt)} visit.
            </p>
          )}

          {missed && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {missedVisitMessage(missed, false)}
            </p>
          )}

          <CustomerPetFields
            customers={customers.map((customer) => ({
              id: customer.id,
              name: `${customer.lastName}, ${customer.firstName} — ${customer.email}`,
            }))}
            pets={pets}
            services={serviceOptions}
            defaultCustomerId={customerId ?? ""}
            defaultPetId={petId ?? ""}
          />

          {/* Date & Time */}
          <div>
            <label htmlFor="scheduledAt" className="block text-sm font-semibold text-stone-700 mb-1.5">
              Date &amp; Time
            </label>
            <input
              id="scheduledAt"
              name="scheduledAt"
              type="datetime-local"
              defaultValue={defaultDtLocal}
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
            />
            <p className="text-xs text-stone-400 mt-1">
              Clear it to stamp the time the appointment is saved — for someone already at the
              counter.
            </p>
          </div>

          {/* Appointment Type */}
          <div>
            <span className="block text-sm font-semibold text-stone-700 mb-2">
              Appointment Type <span className="text-red-700">*</span>
            </span>
            <div className="flex gap-3">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="appointmentType"
                  value="APPOINTMENT"
                  defaultChecked
                  className="accent-amber-600"
                />
                <span className="text-sm text-stone-700">Pre-booked appointment</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="appointmentType"
                  value="WALK_IN"
                  className="accent-amber-600"
                />
                <span className="text-sm text-stone-700">Walk-in</span>
              </label>
            </div>
          </div>

          {/* Groomer and station are not chosen here: the customer's groomer
              takes the visit, at that groomer's station. Both can be changed on
              the appointment itself. */}

          {/* Notes */}
          <div>
            <label htmlFor="visitNotes" className="block text-sm font-semibold text-stone-700 mb-1.5">
              Notes <span className="text-stone-400 font-normal">(optional)</span>
            </label>
            <textarea
              id="visitNotes"
              name="visitNotes"
              rows={3}
              placeholder="Any special instructions for this visit…"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800 resize-none"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center gap-3 pt-2">
            <SubmitButton
              pendingLabel="Booking…"
              className="bg-brand-600 hover:bg-brand-700 text-brand-on-600 hover:text-brand-on-700 px-6 py-2.5 rounded-lg text-sm font-semibold transition-colors disabled:opacity-60"
            >
              Create Appointment
            </SubmitButton>
            <Link
              href="/staff/appointments"
              className="text-sm text-stone-500 hover:text-stone-800 transition-colors"
            >
              Cancel
            </Link>
          </div>
        </form>
      </PageSection>
    </PageShell>
  );
}
