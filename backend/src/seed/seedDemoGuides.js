/**
 * Seed a few clearly-labeled DEMO guides (from data/guides_sample.json) so reviewers
 * don't see an empty site. Safe to re-run: upserts by slug / email.
 *
 *   npm run seed:demo-guides -- --dry-run                    preview, writes nothing
 *   npm run seed:demo-guides                                 insert / update
 *   npm run seed:demo-guides -- --owner-email=you@mail.com   link ONE demo guide (Luxor) to your email
 *   npm run seed:demo-guides -- --remove [--dry-run]         delete everything this script created
 *
 * Labels: name "<Name> (Demo)", bio starts with DEMO_NOTE, slug starts with "demo-".
 * Accounts: demo-guide-N@example.com (reserved domain, never receives mail) with a random
 * password that is never stored or printed, so nobody can log in as them. The optional
 * owner account also gets a random password; its owner sets a real one through the normal
 * "Forgot password?" flow. Photos are left empty (the site shows its default avatar).
 */
import "dotenv/config";
import mongoose from "mongoose";
import crypto from "crypto";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import User from "../models/User.js";
import Guide from "../models/Guide.js";
import Province from "../models/Province.js";

const DEMO_NOTE = "Demo profile for reviewers — not a real guide.";
const DEMO_EMAIL_DOMAIN = "example.com";
// [sample slug, demo slug]. The first Luxor guide is the one linked to --owner-email.
const PICKS = [
  ["ahmed-hassan-cairo", "demo-ahmed-hassan-cairo"],
  ["karim-youssef-cairo", "demo-karim-youssef-cairo"],
  ["mohamed-ali-giza", "demo-mohamed-ali-giza"],
  ["layla-mostafa-giza", "demo-layla-mostafa-giza"],
  ["youssef-farouk-luxor", "demo-youssef-farouk-luxor"],
  ["fatima-mohamed-luxor", "demo-fatima-mohamed-luxor"],
  ["sara-ibrahim-aswan", "demo-sara-ibrahim-aswan"],
  ["tarek-nabil-aswan", "demo-tarek-nabil-aswan"],
  ["omar-khaled-alexandria", "demo-omar-khaled-alexandria"],
  ["mahmoud-salem-red-sea", "demo-mahmoud-salem-red-sea"],
];
const OWNER_SLUG = "demo-youssef-farouk-luxor";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const REMOVE = args.includes("--remove");
const ownerEmail = (args.find((a) => a.startsWith("--owner-email=")) || "").split("=")[1]?.trim().toLowerCase();

const randomPassword = () => crypto.randomBytes(32).toString("base64url") + "Aa1!";
const log = (...m) => console.log(DRY ? "[dry-run]" : "", ...m);

async function remove() {
  const guides = await Guide.find({ slug: /^demo-/ }).select("slug user").lean();
  const demoUsers = await User.find({ email: new RegExp(`^demo-guide-\\d+@${DEMO_EMAIL_DOMAIN.replace(".", "\\.")}$`) })
    .select("email")
    .lean();
  log(`Would delete ${guides.length} demo guides: ${guides.map((g) => g.slug).join(", ") || "-"}`);
  log(`Would delete ${demoUsers.length} demo users (@${DEMO_EMAIL_DOMAIN})`);
  const ownerLinked = guides.filter((g) => !demoUsers.some((u) => String(u._id) === String(g.user)));
  if (ownerLinked.length) log(`Owner account(s) are kept; their role is set back to 'tourist'.`);
  if (DRY) return;
  await Guide.deleteMany({ _id: { $in: guides.map((g) => g._id) } });
  await User.deleteMany({ _id: { $in: demoUsers.map((u) => u._id) } });
  for (const g of ownerLinked) await User.updateOne({ _id: g.user }, { $set: { role: "tourist" } });
  console.log("Removed.");
}

async function seed() {
  const sample = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "guides_sample.json"), "utf8")
  );
  const provinces = new Map((await Province.find({}, "slug").lean()).map((p) => [p.slug, p._id]));

  let n = 0;
  for (const [srcSlug, slug] of PICKS) {
    n += 1;
    const s = sample.find((g) => g.slug === srcSlug);
    if (!s) throw new Error(`Sample guide ${srcSlug} not found`);
    const provinceId = provinces.get(s.province);
    if (!provinceId) throw new Error(`Province ${s.province} not in database`);

    const isOwner = slug === OWNER_SLUG && ownerEmail;
    const email = isOwner ? ownerEmail : `demo-guide-${n}@${DEMO_EMAIL_DOMAIN}`;
    const name = `${s.name} (Demo)`;

    let user = await User.findOne({ email });
    if (isOwner && user && user.role !== "guide") {
      const hasGuide = await Guide.exists({ user: user._id });
      if (!hasGuide) {
        throw new Error(
          `${email} is already registered as a '${user.role}'. Use an email that is not registered yet ` +
            `(you need a separate tourist account to book the demo guide anyway).`
        );
      }
    }
    const existingGuide = await Guide.findOne({ slug }).lean();
    if (existingGuide && user && String(existingGuide.user) !== String(user._id)) {
      throw new Error(`${slug} is linked to a different account; run --remove first to relink it.`);
    }

    log(
      `${existingGuide ? "update" : "create"} ${slug.padEnd(30)} ${s.province.padEnd(11)} ${s.languages.join("/").padEnd(28)} ` +
        `${String(s.pricePerHour).padStart(4)}/h  user=${isOwner ? "<your email>" : email}${user ? " (exists)" : " (new, random unusable password)"}`
    );
    if (DRY) continue;

    if (!user) {
      user = new User({
        email,
        password: randomPassword(), // hashed by the model's pre('save'); never stored or printed in clear
        name,
        role: "guide",
        isEmailVerified: true,
        isActive: true,
      });
      await user.save();
    }
    await Guide.updateOne(
      { slug },
      {
        $set: {
          user: user._id,
          name,
          slug,
          province: provinceId,
          provinces: [provinceId],
          languages: s.languages,
          pricePerHour: s.pricePerHour,
          bio: `${DEMO_NOTE} ${s.bio}`,
          location: s.location,
          isVerified: true,
          isActive: true,
          isLicensed: true,
          canEnterArchaeologicalSites: !!s.canEnterArchaeologicalSites,
          rating: s.rating,
          ratingCount: s.ratingCount,
        },
      },
      { upsert: true, runValidators: true }
    );
  }
  if (!DRY) console.log(`Done: ${PICKS.length} demo guides.`);
  if (!ownerEmail) log(`No --owner-email given: ${OWNER_SLUG} uses a placeholder account.`);
}

const run = async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  await mongoose.connect(process.env.MONGO_URI, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10000 });
  console.log(`Database: ${mongoose.connection.name}`);
  try {
    await (REMOVE ? remove() : seed());
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((err) => {
  console.error("seedDemoGuides failed:", err.message);
  process.exit(1);
});
