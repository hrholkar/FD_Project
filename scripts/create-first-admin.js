/**
 * One-time CLI helper to securely create the first administrator account.
 * Credentials must be provided at runtime via environment variables or CLI flags:
 *   ADMIN_USERNAME=<username> ADMIN_EMAIL=<email> ADMIN_PASSWORD=<password> node scripts/create-first-admin.js
 */
const mongoose = require("mongoose");
const User = require("../models/profile.js");
require("dotenv").config();

function getArg(name) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : "";
}

async function run() {
  const dburl = process.env.ATLAS_URL;
  if (!dburl) {
    throw new Error("ATLAS_URL environment variable is required.");
  }

  const username = (getArg("username") || process.env.ADMIN_USERNAME || "").trim();
  const email = (getArg("email") || process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = getArg("password") || process.env.ADMIN_PASSWORD || "";
  const educationLevel = (getArg("educationLevel") || process.env.ADMIN_EDUCATION_LEVEL || "Administration").trim();

  if (!username || !email || !password) {
    throw new Error("ADMIN_USERNAME, ADMIN_EMAIL, and ADMIN_PASSWORD must be supplied at runtime.");
  }

  await mongoose.connect(dburl);

  const existingAdmin = await User.exists({ isAdmin: true });
  if (existingAdmin) {
    console.log("ABORTED: An administrator account already exists.");
    return;
  }

  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const duplicate = await User.findOne({
    $or: [
      { username: new RegExp(`^${escapeRegex(username)}$`, "i") },
      { email: new RegExp(`^${escapeRegex(email)}$`, "i") },
    ],
  });
  if (duplicate) {
    console.log("ABORTED: Username or email already exists.");
    return;
  }

  const adminUser = new User({
    username,
    email,
    educationLevel,
    isAdmin: true,
  });

  await User.register(adminUser, password);
  console.log(`SUCCESS: First administrator created (username=${adminUser.username}, email=${adminUser.email}, isAdmin=${adminUser.isAdmin})`);
}

run()
  .catch((err) => {
    console.error("FAILED:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
