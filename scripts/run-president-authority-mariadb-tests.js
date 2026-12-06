const { spawnSync } = require('node:child_process');
const path = require('node:path');

const testFile = path.join(
  __dirname,
  '..',
  'tests',
  'organization-president-authority.mariadb.integration.js',
);
const result = spawnSync(process.execPath, ['--test', testFile], {
  cwd: path.join(__dirname, '..'),
  env: {
    ...process.env,
    ORBIT_MARIADB_TEST_RUN: 'YES',
  },
  stdio: 'inherit',
});

if (result.error) throw result.error;
process.exitCode = result.status === null ? 1 : result.status;
