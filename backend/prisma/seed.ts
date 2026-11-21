import "dotenv/config";
import argon2 from "argon2";
import { createDatabase } from "../src/config/database.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("Set DATABASE_URL before seeding");
const db = createDatabase(connectionString);
try {
  const password = process.env.SEED_PASSWORD;
  if (!password || password.length < 12)
    throw Error("Set SEED_PASSWORD with at least 12 characters");
  const department = await db.department.upsert({
    where: { name: "Operations" },
    update: {},
    create: { name: "Operations" },
  });
  await db.user.upsert({
    where: {
      email: (process.env.SEED_EMAIL ?? "admin@bgroceries.local").toLowerCase(),
    },
    update: {},
    create: {
      name: "System Administrator",
      email: (process.env.SEED_EMAIL ?? "admin@bgroceries.local").toLowerCase(),
      role: "ADMIN",
      departmentId: department.id,
      passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    },
  });
  console.log(
    "Administrator and Operations department ready. Existing password unchanged.",
  );
} finally {
  await db.$disconnect();
}
