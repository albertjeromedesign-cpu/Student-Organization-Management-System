const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { pool } = require("../config/database");
const {
  SSC_DEMO_ACCOUNTS,
  seedSscDemoAccounts,
} = require("../database/seed");

const originalGetConnection = pool.getConnection;
afterEach(() => {
  pool.getConnection = originalGetConnection;
});

test("SSC demo definitions match the ten requested email and position pairs", () => {
  const expected = [
    ["ssc.president@my.cspc.edu.ph", "SSC President", "president"],
    [
      "ssc.vp.internal@my.cspc.edu.ph",
      "Vice President for Internal Affairs",
      "officer",
    ],
    [
      "ssc.vp.external@my.cspc.edu.ph",
      "Vice President for External Affairs",
      "officer",
    ],
    ["ssc.secretary@my.cspc.edu.ph", "Executive Secretary", "officer"],
    ["ssc.finance@my.cspc.edu.ph", "Chief Finance Officer", "officer"],
    ["ssc.deputy.finance@my.cspc.edu.ph", "Deputy Finance Officer", "officer"],
    ["ssc.audit@my.cspc.edu.ph", "Audit Commissioner", "member"],
    ["ssc.business@my.cspc.edu.ph", "Business Manager", "officer"],
    ["ssc.pro@my.cspc.edu.ph", "Public Relations Officer", "officer"],
    [
      "ssc.ethics@my.cspc.edu.ph",
      "Chief Ethical Standards Officer",
      "member",
    ],
  ];
  const expectedDisplayNames = new Map([
    ["ssc.president@my.cspc.edu.ph", "SSC President"],
    ["ssc.vp.internal@my.cspc.edu.ph", "VP for Internal Affairs"],
    ["ssc.vp.external@my.cspc.edu.ph", "VP for External Affairs"],
    ["ssc.secretary@my.cspc.edu.ph", "Executive Secretary"],
    ["ssc.finance@my.cspc.edu.ph", "Chief Finance Officer"],
    ["ssc.deputy.finance@my.cspc.edu.ph", "Deputy Finance Officer"],
    ["ssc.audit@my.cspc.edu.ph", "Audit Commissioner"],
    ["ssc.business@my.cspc.edu.ph", "Business Manager"],
    ["ssc.pro@my.cspc.edu.ph", "Public Relations Officer"],
    ["ssc.ethics@my.cspc.edu.ph", "Chief Ethical Standards Officer"],
  ]);

  assert.equal(SSC_DEMO_ACCOUNTS.length, expected.length);
  assert.deepEqual(
    SSC_DEMO_ACCOUNTS.map((account) => [
      account.email,
      account.position,
      account.membershipRole,
    ]),
    expected,
  );
  assert.ok(
    SSC_DEMO_ACCOUNTS.every(
      (account) =>
        account.firstName === "Demo" &&
        account.lastName === expectedDisplayNames.get(account.email) &&
        !Object.hasOwn(account, "permissions") &&
        !Object.hasOwn(account, "positionPermissionSet"),
    ),
  );
});

test("SSC demo seeding skips database access in production", async () => {
  pool.getConnection = async () => {
    assert.fail("Production must not open a database connection for demo accounts.");
  };
  const result = await seedSscDemoAccounts(true);
  assert.equal(result.created, 0);
  assert.equal(result.updated, 0);
  assert.equal(result.alreadyPresent, 0);
  assert.equal(result.byOrganization.SSC.created, 0);
});
