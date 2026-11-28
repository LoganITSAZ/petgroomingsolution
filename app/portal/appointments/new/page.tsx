import { prisma } from "@/lib/prisma";
import { shopDayKey } from "@/lib/utils";
import { shopMoment } from "@/lib/shop-time";
import ServicePicker from "@/components/ServicePicker";
import { PageShell, PageSection, Well, SubmitButton } from "@/components/ui";
import { getServiceOptions } from "@/lib/appointment-services";
import { createAppointment } from "@/lib/create-appointment";
import { auth } from "@/lib/auth";
import { requireFeature } from "@/lib/auth-guards";
import { getConfig } from "@/lib/config";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { acceptDocuments, outstandingDocuments } from "@/lib/documents";
import { storeImageDataUrl } from "@/lib/photos";
import SignaturePad from "@/components/SignaturePad";
import { missedVisitMessage, recentMissedVisits } from "@/lib/no-show";
import Link from "next/link";

// Screen readers announce the title first; without one every page in the
// app reads as the same document (WCAG 2.4.2).
export const metadata = { title: "Book an appointment" };

export default async function PortalNewAppointmentPage(props: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await props.searchParams;
  const session = await auth();
  if (!session || session.user.userType !== "customer") {
    redirect("/login");
  }

  const customerId = session.user.id;

  const [pets, config, serviceOptions, missed] = await Promise.all([
    prisma.pet.findMany({
      where: { customerId, isActive: true },
      orderBy: { name: "asc" },
    }),
    getConfig(),
    getServiceOptions(),
    // The deterrent half of the missed-appointment fee: said before the
    // booking is made, to the person who can still ring instead.
    recentMissedVisits(customerId),
  ]);

  // A version bump has to re-prompt, and a document added since they
  // registered has never been asked: booking is the moment either matters.
  const outstanding = await outstandingDocuments(customerId);
  if (outstanding.length > 0) {
    return (
      <PageShell
        title="One thing first"
        subtitle={
          outstanding.length === 1
            ? `Please read and sign our ${outstanding[0].title.toLowerCase()}.`
            : "Please read and sign these before booking."
        }
        className="max-w-2xl"
      >
        <form action={signOutstanding}>
          {outstanding.map((document) => (
            <PageSection key={document.id} title={document.title}>
              <Well className="max-h-80 overflow-y-auto whitespace-pre-wrap text-sm text-stone-700 py-2">
                {document.body}
              </Well>
              <label className="mt-2 flex items-start gap-2 text-sm text-stone-700">
                <input
                  type="checkbox"
                  name="accepted"
                  value={document.id}
                  required
                  className="mt-0.5 accent-amber-700"
                />
                I have read and agree to {document.title.toLowerCase()} (version {document.version}).
              </label>
            </PageSection>
          ))}
          <PageSection tone="muted">
            <SignaturePad />
            <div className="mt-3 flex justify-end">
              <SubmitButton
                pendingLabel="Saving…"
                className="bg-brand-600 hover:bg-brand-700 text-brand-on-600 hover:text-brand-on-700 px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-60"
              >
                Accept and continue
              </SubmitButton>
            </div>
          </PageSection>
        </form>
      </PageShell>
    );
  }

  if (!config.featureOnlineBooking) {
    return (
      <PageShell title="Book an Appointment" className="max-w-lg">
        <PageSection>
          <Well className="py-3 text-center">
            <p className="text-stone-500 text-sm">Online booking is unavailable right now. Call us to book.</p>
            {config.shopPhone && (
              <a href={`tel:${config.shopPhone}`} className="mt-2 inline-block text-brand-text font-semibold hover:underline">
                {config.shopPhone}
              </a>
            )}
          </Well>
        </PageSection>
      </PageShell>
    );
  }

  // Calculate min/max dates from config
  const now = new Date();
  const leadMs = (config.bookingLeadHours ?? 2) * 60 * 60 * 1000;
  const minDate = new Date(now.getTime() + leadMs);
  const maxDate = new Date(
now.getTime() + (config.bookingWindowDays ?? 30) * 24 * 60 * 60 * 1000
  );

  async function signOutstanding(formData: FormData) {
    "use server";

    const session = await auth();
    if (!session?.user || session.user.userType !== "customer") redirect("/login?type=customer");

    // Re-derived, and only the documents actually ticked are recorded — a
    // signature on a box nobody checked is not agreement.
    const ticked = new Set(formData.getAll("accepted").map(String));
    const owed = (await outstandingDocuments(session.user.id)).filter((document) =>
      ticked.has(document.id)
    );
    if (owed.length === 0) redirect("/portal/appointments/new");

    const headerList = await headers();
    const signature = await storeImageDataUrl(formData.get("signature"));
    await acceptDocuments(session.user.id, owed, {
      signedName: (formData.get("signedName") as string | null) ?? null,
      signaturePhotoId: signature && "id" in signature ? signature.id : null,
      ipAddress: headerList.get("x-real-ip") ?? headerList.get("x-forwarded-for"),
      userAgent: headerList.get("user-agent"),
    });

    revalidatePath("/portal/appointments/new");
    redirect("/portal/appointments/new");
  }

  async function createPortalAppointment(formData: FormData) {
    "use server";

    const session = await auth();
    if (!session || session.user.userType !== "customer") redirect("/login");

    const customerId = session.user.id;

    // The page checks both of these while rendering, but an action is its own
    // endpoint: re-ask here, and send the customer back to the page that
    // explains — the switch-off notice, or the documents to sign.
    await requireFeature("featureOnlineBooking");
    if ((await outstandingDocuments(customerId)).length > 0) redirect("/portal/appointments/new");

    const petId = formData.get("petId") as string;
    const preferredDate = formData.get("preferredDate") as string;
    const preferredTime = formData.get("preferredTime") as string;
    const visitNotes = (formData.get("visitNotes") as string) || null;

    if (!petId || !preferredDate || !preferredTime) {
      throw new Error("Missing required fields");
    }

    // Shop wall clock, not the server's: in production this runs in UTC, and a
    // nine o'clock booking would otherwise be stored as two in the morning.
    const scheduledAt = shopMoment(preferredDate, preferredTime);
    if (Number.isNaN(scheduledAt.getTime())) throw new Error("Pick a valid date and time");

    // One place creates an Appointment. This path used to build the row
    // itself, which is how a customer could book a day the shop is shut, or a
    // day with no kennel left, and land with no groomer attached.
    const result = await createAppointment({
      customerId,
      petId,
      scheduledAt,
      serviceIds: formData.getAll("serviceIds").map((value) => String(value)),
      visitNotes,
      enforceCustomerRules: true,
      note: "Booked online by customer",
    });
    if (!result.ok) redirect(`/portal/appointments/new?error=${encodeURIComponent(result.message)}`);

    redirect("/portal/appointments");
  }

  return (
    <PageShell
      title="Book an Appointment"
      subtitle="We'll confirm shortly, by email."
      back={{ href: "/portal/appointments", label: "Back to My Appointments" }}
      className="max-w-lg"
    >
      <PageSection>
      {/* A refused booking comes back here with the reason — a shut day, a
          full kennel, a time inside the lead window. */}
      {error && (
        <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {/* No pets on file */}
      {pets.length === 0 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-center">
          <p className="text-stone-700 font-medium">No pets on file</p>
          <p className="text-stone-500 text-sm mt-1">
            Add your pet&apos;s profile before booking an appointment.
          </p>
          <Link
            href="/portal/pets/new"
            className="mt-3 inline-block bg-brand-600 hover:bg-brand-700 text-brand-on-600 hover:text-brand-on-700 px-5 py-2 rounded-lg text-sm font-semibold transition-colors"
          >
            Add a Pet
          </Link>
        </div>
      ) : (
        <form action={createPortalAppointment} className="space-y-3">
            {missed && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {missedVisitMessage(missed, true)}
              </p>
            )}

            {/* Pet */}
            <div>
              <label htmlFor="petId" className="block text-sm font-semibold text-stone-700 mb-1.5">
                Which pet? <span className="text-red-700">*</span>
              </label>
              <select
                id="petId"
                name="petId"
                required
                defaultValue=""
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800 bg-white"
              >
                <option value="" disabled>Select a pet…</option>
                {pets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.breed ? ` (${p.breed})` : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Services — book as many as the visit needs */}
            <div>
              <span className="block text-sm font-semibold text-stone-700 mb-1.5">
                Services <span className="text-red-700">*</span>
              </span>
              <ServicePicker services={serviceOptions} />
            </div>

            {/* Preferred Date */}
            <div>
              <label htmlFor="preferredDate" className="block text-sm font-semibold text-stone-700 mb-1.5">
                Preferred Date <span className="text-red-700">*</span>
              </label>
              <input
                id="preferredDate"
                name="preferredDate"
                type="date"
                required
                min={shopDayKey(minDate)}
                max={shopDayKey(maxDate)}
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
              />
              <p className="mt-1 text-xs text-stone-400">
                Available up to {config.bookingWindowDays ?? 30} days in advance.
              </p>
            </div>

            {/* Preferred Time */}
            <div>
              <label htmlFor="preferredTime" className="block text-sm font-semibold text-stone-700 mb-1.5">
                Preferred Time <span className="text-red-700">*</span>
              </label>
              <input
                id="preferredTime"
                name="preferredTime"
                type="time"
                required
                min="08:00"
                max="17:00"
                step={1800}
                defaultValue="09:00"
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
              />
              <p className="mt-1 text-xs text-stone-400">Business hours: 8:00 AM – 5:00 PM</p>
            </div>

            {/* Notes */}
            <div>
              <label htmlFor="visitNotes" className="block text-sm font-semibold text-stone-700 mb-1.5">
                Notes <span className="text-stone-400 font-normal">(optional)</span>
              </label>
              <textarea
                id="visitNotes"
                name="visitNotes"
                rows={3}
                placeholder="Anything we should know for this visit…"
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800 resize-none"
              />
            </div>

            <div className="flex items-center gap-3 pt-1">
              <SubmitButton
                pendingLabel="Requesting…"
                className="bg-brand-600 hover:bg-brand-700 text-brand-on-600 hover:text-brand-on-700 px-6 py-2.5 rounded-lg text-sm font-semibold transition-colors disabled:opacity-60"
              >
                Request Appointment
              </SubmitButton>
              <Link
                href="/portal/appointments"
                className="text-sm text-stone-500 hover:text-stone-800 transition-colors"
              >
                Cancel
              </Link>
            </div>
          </form>
      )}
      </PageSection>
    </PageShell>
  );
}
