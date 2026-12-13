/**
 * Backfill nameNormalized/placeNormalized on existing customers and rebuild indexes
 * so a customer's identity is uniquely the (mobileNormalized, nameNormalized) pair
 * instead of mobileNormalized alone (which merged different people sharing a mobile
 * number, e.g. a family, into a single customer record).
 *
 * Safe to re-run.
 *
 * Usage (from backend/): node scripts/backfillCustomerNameNormalized.js
 * Or: npm run migrate:customer-identity
 */
require("dotenv").config({
  path: require("path").join(__dirname, "..", ".env"),
});
const mongoose = require("mongoose");
const Customer = require("../models/Customer");

function normalizeName(input) {
  return String(input || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

const normalizePlace = normalizeName;

async function run() {
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    console.error("MONGO_URI is not set");
    process.exit(1);
  }
  await mongoose.connect(uri);
  console.log("Connected to MongoDB");

  const cursor = Customer.find({}).cursor();
  let matched = 0;
  let modified = 0;
  for await (const doc of cursor) {
    matched += 1;
    const nameNormalized = normalizeName(doc.name);
    const placeNormalized = normalizePlace(doc.place);
    if (
      doc.nameNormalized !== nameNormalized ||
      doc.placeNormalized !== placeNormalized
    ) {
      await Customer.updateOne(
        { _id: doc._id },
        { $set: { nameNormalized, placeNormalized } },
      );
      modified += 1;
    }
  }
  console.log(
    `[migrate:customer-identity] Backfilled normalized customer fields: matched=${matched}, modified=${modified}`,
  );

  // Drop legacy unique indexes that conflict with the current customer identity.
  // Place is descriptive, not part of uniqueness; identity is mobile + name.
  const collection = Customer.collection;
  const indexes = await collection.indexes();
  const staleIndexes = indexes.filter(
    (idx) =>
      idx.unique &&
      idx.key &&
      ((Object.keys(idx.key).length === 1 &&
        idx.key.mobileNormalized === 1) ||
        (Object.keys(idx.key).length === 2 &&
          idx.key.name === 1 &&
          idx.key.place === 1)),
  );
  for (const staleIndex of staleIndexes) {
    console.log(
      `[migrate:customer-identity] Dropping stale unique index: ${staleIndex.name}`,
    );
    await collection.dropIndex(staleIndex.name);
  }

  // Let Mongoose create the current non-unique search indexes and the unique
  // compound { mobileNormalized, nameNormalized } index.
  await Customer.syncIndexes();
  console.log("[migrate:customer-identity] Indexes synced.");

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("[migrate:customer-identity] Failed:", err);
  process.exit(1);
});
