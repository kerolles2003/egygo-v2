/**
 * Seed provinces and places from backend/data into MongoDB.
 * Idempotent: upserts by slug, so it is safe to run repeatedly.
 *
 *   npm run seed            (uses MONGO_URI from .env / environment)
 */
import "dotenv/config";
import mongoose from "mongoose";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import Province from "../models/Province.js";
import Place from "../models/Place.js";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const run = async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  await mongoose.connect(process.env.MONGO_URI);

  const provinces = readJson(join(dataDir, "eg_gov_provinces.json"));
  for (const p of provinces) {
    await Province.updateOne({ slug: p.slug }, { $set: p }, { upsert: true, runValidators: true });
  }
  const provinceIds = new Map(
    (await Province.find({}, "slug")).map((p) => [p.slug, p._id])
  );
  console.log(`Provinces: ${provinceIds.size}`);

  let placeCount = 0;
  const placesDir = join(dataDir, "places_by_province");
  for (const file of readdirSync(placesDir).filter((f) => f.endsWith(".places.json"))) {
    const provinceSlug = file.replace(".places.json", "");
    const provinceId = provinceIds.get(provinceSlug);
    if (!provinceId) {
      console.warn(`Skipping ${file}: no province with slug "${provinceSlug}"`);
      continue;
    }
    // Two formats exist: a flat array of places (with `location`), or
    // { "<Province>": { "<category>": [places with `coordinates`] } }.
    const raw = readJson(join(placesDir, file));
    const places_ = Array.isArray(raw)
      ? raw
      : Object.values(Object.values(raw)[0] || {}).flat();
    {
      for (const { coordinates: c, location, currency, province, ...place } of places_) {
        const coordinates = c || location?.coordinates;
        try {
          await Place.updateOne(
            { slug: place.slug },
            {
              $set: {
                ...place,
                province: provinceId,
                location: { type: "Point", coordinates },
              },
            },
            { upsert: true, runValidators: true }
          );
          placeCount++;
        } catch (err) {
          console.warn(`Skipping place ${place.slug}: ${err.message}`);
        }
      }
    }
  }
  console.log(`Places upserted: ${placeCount}`);
};

run()
  .catch((err) => {
    console.error("Seed failed:", err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
