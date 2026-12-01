const { closePool } = require("../config/database");
const { seedCollegeDepartments } = require("../database/seed");

async function main() {
  try {
    const result = await seedCollegeDepartments();
    console.log(
      `[seed] College Departments verified: ${result.inserted} inserted, ${result.repaired} repaired, ${result.alreadyPresent} already present.`,
    );
  } finally {
    await closePool();
  }
}

main().catch((error) => {
  console.error("[seed] College Department seeding failed:", error.message);
  process.exitCode = 1;
});
