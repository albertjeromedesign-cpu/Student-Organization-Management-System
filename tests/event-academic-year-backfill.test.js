const assert = require('node:assert/strict');
const test = require('node:test');
const {
  NULL_EVENT_QUERY,
  assertSafeDatabaseConfig,
  applyMatchedEvents,
  buildBackfillPlan,
} = require('../scripts/backfill-event-academic-years');

function event(overrides = {}) {
  return {
    id: 1,
    title: 'Historical event',
    owner_organization_id: 1,
    owner_organization_name: 'Organization One',
    creator_id: 21,
    creator_account: 'creator@example.test',
    created_at: '2025-08-20 10:00:00',
    start_at: '2035-09-01 10:00:00',
    ...overrides,
  };
}

function creationAudit(eventRow, overrides = {}) {
  return {
    id: 101,
    actor_user_id: eventRow.creator_id,
    actor_account: eventRow.creator_account,
    action: 'organization.event.draft_created',
    target_type: 'event',
    target_id: String(eventRow.id),
    details: JSON.stringify({
      organizationId: eventRow.owner_organization_id,
      eventOrganizationId: eventRow.owner_organization_id,
      status: 'draft',
    }),
    created_at: eventRow.created_at,
    ...overrides,
  };
}

function catalogRow(overrides = {}) {
  return {
    id: 11,
    organization_id: 1,
    academic_year_id: 101,
    year_name: '2024-2025',
    is_active: 1,
    created_at: '2024-06-01 00:00:00',
    updated_at: '2024-06-01 00:00:00',
    ...overrides,
  };
}

function activationAudit({
  id = 301,
  organizationId = 1,
  catalogId = 12,
  targetYearId = 102,
  previousYearIds = [101],
  createdAt = '2025-09-01 09:00:00',
} = {}) {
  return {
    id,
    action: 'organization.academic_year_activated',
    target_type: 'organization_year_catalog',
    target_id: String(catalogId),
    details: JSON.stringify({
      organizationId,
      academicYearId: targetYearId,
      previousActiveAcademicYears: previousYearIds.map((id) => ({ id })),
    }),
    created_at: createdAt,
  };
}

function planData(events, creationAuditRows, activationAuditRows, yearCatalog) {
  return {
    counts: { total_events: events.length, assigned_year_events: 0 },
    events,
    creationAudit: creationAuditRows,
    activationAudit: activationAuditRows,
    yearCatalog,
  };
}

test('historical assignment uses the creator workspace activation timeline, not event date or collaborator year', () => {
  const first = event({
    id: 1,
    created_at: '2025-08-20 10:00:00',
    start_at: '2035-09-01 10:00:00',
    collaborator_organization_id: 2,
    collaborator_academic_year_id: 201,
  });
  const second = event({
    id: 2,
    owner_organization_id: 2,
    owner_organization_name: 'Organization Two',
    creator_id: 22,
    creator_account: 'other-creator@example.test',
    created_at: '2025-10-10 10:00:00',
  });
  const report = buildBackfillPlan(planData(
    [first, second],
    [creationAudit(first), creationAudit(second, {
      id: 102,
      actor_user_id: second.creator_id,
      actor_account: second.creator_account,
      target_id: String(second.id),
      details: JSON.stringify({ organizationId: 2, status: 'draft' }),
    })],
    [activationAudit()],
    [
      catalogRow({ id: 11, organization_id: 1, academic_year_id: 101, is_active: 0, updated_at: '2025-09-01 09:00:00' }),
      catalogRow({ id: 12, organization_id: 1, academic_year_id: 102, year_name: '2025-2026', is_active: 1, created_at: '2025-08-01 00:00:00', updated_at: '2025-09-01 09:00:00' }),
      catalogRow({ id: 21, organization_id: 2, academic_year_id: 201, year_name: '2025-2026', is_active: 1 }),
    ]
  ));

  assert.deepEqual(report.counts, {
    totalEvents: 2,
    nullYearEvents: 2,
    alreadyAssigned: 0,
    matched: 2,
    unmatched: 0,
    ambiguous: 0,
    updated: 0,
    skippedChanged: 0,
  });
  assert.deepEqual(
    report.matchedEvents.map((row) => [row.eventId, row.academicYearId]),
    [[1, 101], [2, 201]]
  );
  assert.match(report.matchedEvents[0].availableEvidence.join(' '), /workspace #1 matches the event owner/);
});

test('unchanged catalog timestamps provide historical evidence when no activation audit exists', () => {
  const row = event({ created_at: '2026-11-30 07:54:36' });
  const report = buildBackfillPlan(planData(
    [row],
    [creationAudit(row)],
    [],
    [catalogRow({
      id: 11,
      organization_id: 1,
      academic_year_id: 101,
      year_name: '2026-2027',
      created_at: '2026-11-30 05:42:26',
      updated_at: '2026-11-30 05:42:26',
    })]
  ));
  assert.equal(report.matchedEvents[0].academicYearId, 101);
  assert.equal(report.matchedEvents[0].academicYearName, '2026-2027');
});

test('missing creation evidence stays unmatched and conflicting creator/workspace evidence is reviewed', () => {
  const noAudit = event({ id: 1 });
  const mismatch = event({ id: 2 });
  const report = buildBackfillPlan(planData(
    [noAudit, mismatch],
    [
      creationAudit(mismatch, {
        id: 102,
        target_id: '2',
        details: JSON.stringify({ organizationId: 7, eventOrganizationId: 7 }),
      }),
    ],
    [],
    [catalogRow()]
  ));

  assert.equal(report.counts.matched, 0);
  assert.equal(report.counts.unmatched, 1);
  assert.equal(report.counts.ambiguous, 1);
  assert.match(report.systemAdminReview[0].reason, /No event-creation audit row/);
  assert.equal(report.systemAdminReview[1].creatorId, mismatch.creator_id);
  assert.equal(report.systemAdminReview[1].ownerOrganizationId, mismatch.owner_organization_id);
});

test('catalog changes without a continuous activation history remain ambiguous', () => {
  const row = event({ created_at: '2025-08-20 10:00:00' });
  const report = buildBackfillPlan(planData(
    [row],
    [creationAudit(row)],
    [],
    [catalogRow({ updated_at: '2025-09-01 09:00:00' })]
  ));
  assert.equal(report.counts.ambiguous, 1);
  assert.match(report.systemAdminReview[0].reason, /catalog was updated/);
});

test('backfill updates are idempotent and never overwrite a non-NULL Academic Year', async () => {
  const statements = [];
  let nullYear = true;
  const executor = {
    async execute(sql, params) {
      statements.push({ sql, params });
      if (!nullYear) return [{ affectedRows: 0 }];
      nullYear = false;
      return [{ affectedRows: 1 }];
    },
  };
  const matches = [{
    eventId: 45,
    ownerOrganizationId: 1,
    academicYearId: 101,
  }];

  assert.deepEqual(await applyMatchedEvents(executor, matches), { updated: 1, skippedChanged: 0 });
  assert.deepEqual(await applyMatchedEvents(executor, matches), { updated: 0, skippedChanged: 1 });
  assert.match(statements[0].sql, /academic_year_id IS NULL/);
  assert.deepEqual(statements[0].params, [101, 45, 1]);
  assert.match(NULL_EVENT_QUERY, /e\.academic_year_id IS NULL/);
});

test('backfill refuses production, remote, and non-local database targets', () => {
  const localConfig = {
    isProduction: false,
    nodeEnv: 'development',
    db: { host: '127.0.0.1', database: 'cspc_orbit_local' },
  };
  assert.doesNotThrow(() => assertSafeDatabaseConfig(localConfig));
  assert.throws(() => assertSafeDatabaseConfig({ ...localConfig, isProduction: true }));
  assert.throws(() => assertSafeDatabaseConfig({
    ...localConfig,
    db: { ...localConfig.db, host: 'db.example.invalid' },
  }));
  assert.throws(() => assertSafeDatabaseConfig({
    ...localConfig,
    db: { ...localConfig.db, database: 'cspc_orbit' },
  }));
});
