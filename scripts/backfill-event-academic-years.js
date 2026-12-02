const { loadConfig } = require('../config/env');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const EVENT_CREATION_ACTIONS = new Set([
  'organization.event.created',
  'organization.event.draft_created',
]);

function assertSafeDatabaseConfig(config) {
  const databaseNameIsLocal = /(^|[_-])local($|[_-])/i.test(config.db.database);
  if (
    config.isProduction
    || config.nodeEnv !== 'development'
    || !LOCAL_HOSTS.has(config.db.host.toLowerCase())
    || !databaseNameIsLocal
  ) {
    throw new Error(
      'Refusing event Academic Year backfill: use a development database with a loopback host and a local database name.'
    );
  }
}

function normalizeId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function normalizeTimestamp(value) {
  if (value instanceof Date) return value.toISOString().replace('T', ' ').slice(0, 19);
  return String(value || '').replace('T', ' ').slice(0, 19);
}

function parseDetails(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const NULL_EVENT_QUERY = `
  SELECT e.id, e.title, e.organization_id AS owner_organization_id,
         owner.name AS owner_organization_name, e.created_by AS creator_id,
         creator.email AS creator_account,
         DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
  FROM events e
  LEFT JOIN organizations owner ON owner.id = e.organization_id
  LEFT JOIN users creator ON creator.id = e.created_by
  WHERE e.academic_year_id IS NULL
  ORDER BY e.id
`;

async function loadBackfillData(executor, { lockNullEvents = false } = {}) {
  const eventQuery = `${NULL_EVENT_QUERY.trim()}${lockNullEvents ? ' FOR UPDATE' : ''}`;
  const [counts] = await executor.execute(`
    SELECT COUNT(*) AS total_events,
           SUM(academic_year_id IS NULL) AS null_year_events,
           SUM(academic_year_id IS NOT NULL) AS assigned_year_events
    FROM events
  `);
  const [events] = await executor.execute(eventQuery);
  const [creationAudit] = await executor.execute(`
    SELECT a.id, a.actor_user_id, actor.email AS actor_account, a.action,
           a.target_type, a.target_id, a.details,
           DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
    FROM audit_logs a
    LEFT JOIN users actor ON actor.id = a.actor_user_id
    WHERE a.action IN ('organization.event.created', 'organization.event.draft_created')
      AND a.target_type = 'event'
    ORDER BY a.created_at, a.id
  `);
  const [activationAudit] = await executor.execute(`
    SELECT id, actor_user_id, action, target_type, target_id, details,
           DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
    FROM audit_logs
    WHERE action = 'organization.academic_year_activated'
      AND target_type = 'organization_year_catalog'
    ORDER BY created_at, id
  `);
  const catalogQuery = `
    SELECT oy.id, oy.organization_id, oy.academic_year_id,
           COALESCE(oy.display_name, y.name) AS year_name, oy.is_active,
           DATE_FORMAT(oy.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
           DATE_FORMAT(oy.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
    FROM organization_year_catalog oy
    INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
    ORDER BY oy.organization_id, oy.academic_year_id
    ${lockNullEvents ? 'FOR UPDATE' : ''}
  `;
  const [yearCatalog] = await executor.execute(catalogQuery);
  return { counts: counts[0] || {}, events, creationAudit, activationAudit, yearCatalog };
}

function activationLogsForOrganization(activationAudit, yearCatalog, organizationId) {
  const catalogById = new Map(yearCatalog.map((row) => [String(row.id), row]));
  return activationAudit.filter((row) => {
    const details = parseDetails(row.details);
    const targetCatalog = catalogById.get(String(row.target_id));
    return Number(details?.organizationId) === organizationId
      || Number(targetCatalog?.organization_id) === organizationId;
  });
}

function normalizeActivationLog(row, yearCatalog, organizationId) {
  const details = parseDetails(row.details);
  const catalogRow = yearCatalog.find((year) => String(year.id) === String(row.target_id));
  const detailsOrganizationId = normalizeId(details?.organizationId);
  const targetYearId = normalizeId(details?.academicYearId);
  const previous = details?.previousActiveAcademicYears;
  const previousYearIds = Array.isArray(previous)
    ? previous.map((year) => normalizeId(year?.id))
    : null;

  if (
    !details
    || detailsOrganizationId !== organizationId
    || Number(catalogRow?.organization_id) !== organizationId
    || !targetYearId
    || Number(catalogRow?.academic_year_id) !== targetYearId
    || !previousYearIds
    || previousYearIds.some((id) => !id)
  ) {
    return { valid: false, id: Number(row.id), createdAt: normalizeTimestamp(row.created_at) };
  }
  return {
    valid: true,
    id: Number(row.id),
    createdAt: normalizeTimestamp(row.created_at),
    targetYearId,
    previousYearIds,
  };
}

function yearRecordAt(yearCatalog, organizationId, academicYearId, timestamp) {
  return yearCatalog.find((row) => (
    Number(row.organization_id) === organizationId
    && Number(row.academic_year_id) === academicYearId
    && normalizeTimestamp(row.created_at) <= timestamp
  ));
}

function isActive(row) {
  return Number(row.is_active) === 1;
}

function resolveHistoricalYear(event, activationAudit, yearCatalog) {
  const organizationId = normalizeId(event.owner_organization_id);
  const eventCreatedAt = normalizeTimestamp(event.created_at);
  if (!organizationId || !eventCreatedAt) {
    return { status: 'unmatched', reason: 'Owner organization or creation timestamp is missing.' };
  }

  const organizationYears = yearCatalog.filter(
    (row) => Number(row.organization_id) === organizationId
  );
  if (!organizationYears.length) {
    return { status: 'unmatched', reason: 'No Academic Year catalog history exists for the creation workspace.' };
  }

  const rawLogs = activationLogsForOrganization(activationAudit, yearCatalog, organizationId);
  const logs = rawLogs
    .map((row) => normalizeActivationLog(row, yearCatalog, organizationId))
    .sort((left, right) => (
      left.createdAt.localeCompare(right.createdAt) || left.id - right.id
    ));
  if (logs.some((log) => !log.valid)) {
    return {
      status: 'ambiguous',
      reason: 'Academic Year activation history contains an incomplete or conflicting audit record.',
      evidence: rawLogs.map((row) => `activation audit #${row.id}`),
    };
  }

  if (logs.some((log) => log.createdAt === eventCreatedAt)) {
    return {
      status: 'ambiguous',
      reason: 'Event creation and Academic Year activation share a timestamp with insufficient ordering precision.',
      evidence: logs.filter((log) => log.createdAt === eventCreatedAt)
        .map((log) => `activation audit #${log.id}`),
    };
  }

  const priorIndex = logs.reduce(
    (latest, log, index) => (log.createdAt < eventCreatedAt ? index : latest),
    -1
  );

  if (priorIndex >= 0) {
    const prior = logs[priorIndex];
    const following = logs[priorIndex + 1];
    if (following && (
      following.previousYearIds.length !== 1
      || following.previousYearIds[0] !== prior.targetYearId
    )) {
      return {
        status: 'ambiguous',
        reason: 'Adjacent activation audit records do not form a continuous active-year history.',
        evidence: [`activation audit #${prior.id}`, `activation audit #${following.id}`],
      };
    }

    const candidate = yearRecordAt(yearCatalog, organizationId, prior.targetYearId, eventCreatedAt);
    if (!candidate) {
      return {
        status: 'unmatched',
        reason: 'The activation audit year was not cataloged in the creation workspace at the event timestamp.',
        evidence: [`activation audit #${prior.id}`],
      };
    }

    const intervalEnd = following ? following.createdAt : null;
    const unloggedCatalogChange = organizationYears.some((row) => {
      const updatedAt = normalizeTimestamp(row.updated_at);
      return updatedAt > prior.createdAt
        && (!intervalEnd || updatedAt < intervalEnd)
        && updatedAt > eventCreatedAt;
    });
    if (unloggedCatalogChange) {
      return {
        status: 'ambiguous',
        reason: 'The workspace Academic Year catalog changed between recorded activation events.',
        evidence: [`activation audit #${prior.id}`],
      };
    }

    if (!following) {
      const activeYears = organizationYears.filter(isActive);
      const changesAfterLastAudit = organizationYears.some(
        (row) => normalizeTimestamp(row.created_at) <= prior.createdAt
          && normalizeTimestamp(row.updated_at) > prior.createdAt
      );
      if (
        activeYears.length !== 1
        || Number(activeYears[0]?.academic_year_id) !== prior.targetYearId
        || changesAfterLastAudit
      ) {
        return {
          status: 'ambiguous',
          reason: 'The latest activation audit does not agree with the current catalog state.',
          evidence: [`activation audit #${prior.id}`],
        };
      }
    }

    return {
      status: 'matched',
      academicYearId: prior.targetYearId,
      academicYearName: candidate.year_name,
      evidence: [`activation audit #${prior.id} established the active year at creation time`],
    };
  }

  if (logs.length) {
    const first = logs[0];
    if (first.previousYearIds.length !== 1) {
      return {
        status: 'ambiguous',
        reason: 'The earliest activation audit records zero or multiple previously active years.',
        evidence: [`activation audit #${first.id}`],
      };
    }
    const candidate = yearRecordAt(yearCatalog, organizationId, first.previousYearIds[0], eventCreatedAt);
    if (!candidate) {
      return {
        status: 'unmatched',
        reason: 'The earliest recorded active year was not cataloged at the event creation timestamp.',
        evidence: [`activation audit #${first.id}`],
      };
    }
    const unrecordedChange = organizationYears.some((row) => {
      const createdAt = normalizeTimestamp(row.created_at);
      const updatedAt = normalizeTimestamp(row.updated_at);
      return createdAt <= first.createdAt
        && updatedAt > createdAt
        && updatedAt < first.createdAt;
    });
    if (unrecordedChange) {
      return {
        status: 'ambiguous',
        reason: 'Catalog updates before the earliest activation audit leave the earlier active-year timeline uncertain.',
        evidence: [`activation audit #${first.id}`],
      };
    }
    return {
      status: 'matched',
      academicYearId: first.previousYearIds[0],
      academicYearName: candidate.year_name,
      evidence: [`activation audit #${first.id} records the prior active year`],
    };
  }

  const rowsAtCreation = organizationYears.filter(
    (row) => normalizeTimestamp(row.created_at) <= eventCreatedAt
  );
  if (!rowsAtCreation.length) {
    return {
      status: 'unmatched',
      reason: 'No Academic Year catalog entry existed for the workspace at event creation time.',
    };
  }
  if (rowsAtCreation.some(
    (row) => normalizeTimestamp(row.updated_at) !== normalizeTimestamp(row.created_at)
  )) {
    return {
      status: 'ambiguous',
      reason: 'The Academic Year catalog was updated but no activation history explains its state at event creation.',
      evidence: ['organization_year_catalog created_at/updated_at timestamps'],
    };
  }
  const activeRows = rowsAtCreation.filter(isActive);
  if (activeRows.length !== 1) {
    return {
      status: 'ambiguous',
      reason: 'The unchanged workspace catalog does not show exactly one active Academic Year at event creation.',
      evidence: ['organization_year_catalog active flags and timestamps'],
    };
  }
  return {
    status: 'matched',
    academicYearId: Number(activeRows[0].academic_year_id),
    academicYearName: activeRows[0].year_name,
    evidence: [
      `Academic Year catalog entry #${activeRows[0].id} was active and unchanged from ${normalizeTimestamp(activeRows[0].created_at)}`,
    ],
  };
}

function reviewRecord(event, creatorId, creatorAccount, evidence, reason) {
  return {
    eventId: Number(event.id),
    title: event.title || 'Untitled event',
    creatorId,
    creatorAccount: creatorAccount || null,
    ownerOrganizationId: Number(event.owner_organization_id) || null,
    ownerOrganization: event.owner_organization_name || null,
    createdAt: normalizeTimestamp(event.created_at) || null,
    availableEvidence: evidence,
    reason,
  };
}

function buildBackfillPlan(data) {
  const matches = [];
  const unmatched = [];
  const ambiguous = [];

  for (const event of data.events) {
    const eventId = String(event.id);
    const creationRecords = data.creationAudit.filter((row) => (
      row.target_type === 'event'
      && String(row.target_id) === eventId
      && EVENT_CREATION_ACTIONS.has(row.action)
    ));
    if (!creationRecords.length) {
      unmatched.push(reviewRecord(
        event,
        normalizeId(event.creator_id),
        event.creator_account,
        [],
        'No event-creation audit row identifies the original creator workspace.'
      ));
      continue;
    }
    if (creationRecords.length !== 1) {
      ambiguous.push(reviewRecord(
        event,
        normalizeId(event.creator_id),
        event.creator_account,
        creationRecords.map((row) => `creation audit #${row.id} (${row.action})`),
        'Multiple event-creation audit rows exist for this event.'
      ));
      continue;
    }

    const creation = creationRecords[0];
    const details = parseDetails(creation.details);
    const ownerOrganizationId = normalizeId(event.owner_organization_id);
    const creatorId = normalizeId(event.creator_id) || normalizeId(creation.actor_user_id);
    const workspaceId = normalizeId(details?.organizationId)
      || normalizeId(details?.eventOrganizationId);
    const hasConflictingWorkspaceIds = details?.organizationId
      && details?.eventOrganizationId
      && Number(details.organizationId) !== Number(details.eventOrganizationId);
    const creationEvidence = [`creation audit #${creation.id} (${creation.action})`];
    if (
      !details
      || !creatorId
      || (event.creator_id && creation.actor_user_id
        && Number(event.creator_id) !== Number(creation.actor_user_id))
      || !workspaceId
      || !ownerOrganizationId
      || workspaceId !== ownerOrganizationId
      || hasConflictingWorkspaceIds
      || normalizeTimestamp(creation.created_at) < normalizeTimestamp(event.created_at)
    ) {
      ambiguous.push(reviewRecord(
        event,
        creatorId,
        event.creator_account || creation.actor_account,
        creationEvidence,
        'Creator, creation workspace, owner, or creation audit timestamp conflicts or is incomplete.'
      ));
      continue;
    }

    const resolution = resolveHistoricalYear(event, data.activationAudit, data.yearCatalog);
    const evidence = [
      ...creationEvidence,
      `workspace #${workspaceId} matches the event owner`,
      ...((resolution.evidence) || []),
    ];
    const record = reviewRecord(
      event,
      creatorId,
      event.creator_account || creation.actor_account,
      evidence,
      resolution.reason || null
    );
    if (resolution.status === 'matched') {
      matches.push({
        ...record,
        academicYearId: resolution.academicYearId,
        academicYearName: resolution.academicYearName,
        reason: undefined,
      });
    } else if (resolution.status === 'unmatched') {
      unmatched.push(record);
    } else {
      ambiguous.push(record);
    }
  }

  return {
    mode: 'dry-run',
    counts: {
      totalEvents: Number(data.counts.total_events) || 0,
      nullYearEvents: data.events.length,
      alreadyAssigned: Number(data.counts.assigned_year_events) || 0,
      matched: matches.length,
      unmatched: unmatched.length,
      ambiguous: ambiguous.length,
      updated: 0,
      skippedChanged: 0,
    },
    matchedEvents: matches,
    systemAdminReview: [...unmatched, ...ambiguous],
  };
}

async function applyMatchedEvents(executor, matches) {
  let updated = 0;
  let skippedChanged = 0;
  for (const event of matches) {
    const [result] = await executor.execute(
      `UPDATE events
       SET academic_year_id = ?
       WHERE id = ? AND organization_id = ? AND academic_year_id IS NULL`,
      [event.academicYearId, event.eventId, event.ownerOrganizationId]
    );
    if (Number(result.affectedRows) === 1) updated += 1;
    else skippedChanged += 1;
  }
  return { updated, skippedChanged };
}

function parseArguments(args) {
  const unknown = args.filter((argument) => !['--apply', '--help'].includes(argument));
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(', ')}`);
  return { apply: args.includes('--apply'), help: args.includes('--help') };
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  if (options.help) {
    console.log('Usage: node scripts/backfill-event-academic-years.js [--apply]');
    console.log('Default mode is a read-only dry run. --apply updates only proven NULL event years.');
    return;
  }

  const config = loadConfig();
  assertSafeDatabaseConfig(config);
  const { pool, closePool } = require('../config/database');
  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    if (options.apply) {
      await connection.beginTransaction();
      transactionOpen = true;
    }
    const report = buildBackfillPlan(await loadBackfillData(connection, {
      lockNullEvents: options.apply,
    }));
    report.mode = options.apply ? 'apply' : 'dry-run';
    if (options.apply) {
      const result = await applyMatchedEvents(connection, report.matchedEvents);
      report.counts.updated = result.updated;
      report.counts.skippedChanged = result.skippedChanged;
      await connection.commit();
      transactionOpen = false;
    }
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (transactionOpen) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Backfill rollback failed:', rollbackError.message);
      }
    }
    throw error;
  } finally {
    connection.release();
    await closePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  NULL_EVENT_QUERY,
  assertSafeDatabaseConfig,
  applyMatchedEvents,
  buildBackfillPlan,
  loadBackfillData,
  parseArguments,
  resolveHistoricalYear,
};
