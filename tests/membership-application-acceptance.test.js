const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');

test('membership application acceptance modal uses a required dynamic position dropdown', async () => {
  const view = await fs.readFile(
    'views/organization/applications.ejs',
    'utf8'
  );

  assert.match(view, /Accept Membership Application/);
  assert.match(view, /Available Position/);
  assert.match(view, /name="positionId"/);
  assert.match(view, /required/);
  assert.match(view, /No available positions in this organization\./);
  assert.match(view, /Confirm &amp; Accept/);
  assert.match(view, /availableOrganizationPositions\.forEach/);
});

test('membership acceptance client prevents repeat submits and requires a selected position', async () => {
  const script = await fs.readFile(
    'public/js/membership-application-review.js',
    'utf8'
  );

  assert.match(script, /confirmButton\.disabled = !select\.value/);
  assert.match(script, /aria-busy/);
  assert.match(script, /!select\.value/);
});

test('membership acceptance service creates and assigns an active membership in the transaction', async () => {
  const service = await fs.readFile(
    'services/organization-workspace.service.js',
    'utf8'
  );

  assert.match(service, /validateNewOrganizationYearMemberAssignment/);
  assert.match(service, /INSERT INTO organization_members/);
  assert.match(service, /insertNewOrganizationYearMemberAssignment/);
  assert.match(service, /UPDATE membership_applications[\s\S]*status = \?/);
  assert.match(service, /syncOrganizationMemberRole/);
  assert.match(service, /ER_DUP_ENTRY/);
});
