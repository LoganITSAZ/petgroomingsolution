import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { CoatType, Species } from "@prisma/client";
import Link from "next/link";
import { PageShell, PageSection } from "@/components/ui";

// Screen readers announce the title first; without one every page in the
// app reads as the same document (WCAG 2.4.2).
export const metadata = { title: "Add a pet" };

export default async function NewPetPage() {
  const session = await auth();
  if (!session?.user || session.user.userType !== "customer") redirect("/login?type=customer");

  async function createPet(formData: FormData) {
    "use server";

    const session = await auth();
    if (!session?.user || session.user.userType !== "customer") redirect("/login?type=customer");
    const customerId = session.user.id;

    // Every value is checked before it reaches the enum and date columns: a
    // tampered species or a garbled date was a 500 rather than a refusal.
    const text = (key: string, max: number) => String(formData.get(key) ?? "").trim().slice(0, max);
    const name = text("name", 80);
    const species = Object.values(Species).find((value) => value === formData.get("species"));
    const coatType = Object.values(CoatType).find((value) => value === formData.get("coatType")) ?? null;
    const dateOfBirth = text("dateOfBirth", 10) ? new Date(`${text("dateOfBirth", 10)}T00:00:00Z`) : null;
    const weightLbs = text("weightLbs", 10) ? Number(text("weightLbs", 10)) : null;

    if (!name || !species) return;
    if (dateOfBirth && (Number.isNaN(dateOfBirth.getTime()) || dateOfBirth > new Date())) return;
    if (weightLbs !== null && !(Number.isFinite(weightLbs) && weightLbs > 0 && weightLbs < 400)) return;

    await prisma.pet.create({
      data: {
        customerId,
        name,
        species,
        breed: text("breed", 80) || null,
        dateOfBirth,
        weightLbs,
        coatType,
        groomingNotes: text("groomingNotes", 2000) || null,
      },
    });

    revalidatePath("/portal/pets");
    redirect("/portal/pets");
  }

  return (
    <PageShell
      title="Add a Pet"
      subtitle="Tell us about your furry family member."
      back={{ href: "/portal/pets", label: "Back to My Pets" }}
      className="max-w-xl"
    >
      <PageSection>
        <form action={createPet} className="space-y-5">
        {/* Name */}
        <div>
          <label htmlFor="name" className="block text-sm font-semibold text-stone-700 mb-1">
            Pet Name <span className="text-red-700">*</span>
          </label>
          <input
            id="name"
            name="name"
            type="text"
            required
            placeholder="e.g. Biscuit"
            className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
          />
        </div>

        {/* Species */}
        <div>
          <label htmlFor="species" className="block text-sm font-semibold text-stone-700 mb-1">
            Species <span className="text-red-700">*</span>
          </label>
          <select
            id="species"
            name="species"
            required
            defaultValue=""
            className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
          >
            <option value="" disabled>Select species…</option>
            <option value="DOG">Dog</option>
            <option value="CAT">Cat</option>
            <option value="OTHER">Other</option>
          </select>
        </div>

        {/* Breed */}
        <div>
          <label htmlFor="breed" className="block text-sm font-semibold text-stone-700 mb-1">
            Breed <span className="text-stone-400 font-normal">(optional)</span>
          </label>
          <input
            id="breed"
            name="breed"
            type="text"
            placeholder="e.g. Golden Retriever"
            className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
          />
        </div>

        {/* Date of Birth + Weight */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="dateOfBirth" className="block text-sm font-semibold text-stone-700 mb-1">
              Date of Birth <span className="text-stone-400 font-normal">(optional)</span>
            </label>
            <input
              id="dateOfBirth"
              name="dateOfBirth"
              type="date"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
            />
          </div>
          <div>
            <label htmlFor="weightLbs" className="block text-sm font-semibold text-stone-700 mb-1">
              Weight (lbs) <span className="text-stone-400 font-normal">(optional)</span>
            </label>
            <input
              id="weightLbs"
              name="weightLbs"
              type="number"
              step="0.1"
              min="0"
              placeholder="e.g. 35"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
            />
          </div>
        </div>

        {/* Coat Type */}
        <div>
          <label htmlFor="coatType" className="block text-sm font-semibold text-stone-700 mb-1">
            Coat Type <span className="text-stone-400 font-normal">(optional)</span>
          </label>
          <select
            id="coatType"
            name="coatType"
            defaultValue=""
            className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800"
          >
            <option value="">Select coat type…</option>
            <option value="SHORT">Short</option>
            <option value="MEDIUM">Medium</option>
            <option value="LONG">Long</option>
            <option value="DOUBLE">Double</option>
            <option value="CURLY">Curly</option>
            <option value="WIRE">Wire</option>
            <option value="HAIRLESS">Hairless</option>
          </select>
        </div>

        {/* Grooming Notes */}
        <div>
          <label htmlFor="groomingNotes" className="block text-sm font-semibold text-stone-700 mb-1">
            Grooming Notes <span className="text-stone-400 font-normal">(optional)</span>
          </label>
          <textarea
            id="groomingNotes"
            name="groomingNotes"
            rows={3}
            placeholder="Standing instructions for every visit, e.g. 'trim ears short, sensitive around paws'"
            className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-800 resize-y"
          />
        </div>

        {/* Submit */}
        <div className="flex items-center gap-3 pt-1">
          <button
            type="submit"
            className="bg-brand-600 hover:bg-brand-700 text-brand-on-600 hover:text-brand-on-700 px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors"
          >
            Add Pet
          </button>
          <Link
            href="/portal/pets"
            className="text-sm text-stone-500 hover:text-stone-700 font-medium"
          >
            Cancel
          </Link>
        </div>
        </form>
      </PageSection>
    </PageShell>
  );
}
