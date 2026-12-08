const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  EventAttendanceError,
  checkInWithQr,
  closeAttendanceSession,
  generateAttendanceQr,
  getAttendanceManagementPageData,
} = require('../services/event-attendance.service');

const ORGANIZATION_ID = 8;
const EVENT_ID = 12;
const SESSION_ID = 11;
const SECOND_SESSION_ID = 13;
const ACTOR_ID = 900;

function createStore() {
  return {
    event: {
      id: EVENT_ID,
      organization_id: ORGANIZATION_ID,
      academic_year_id: 2026,
      title: 'QR persistence test',
      status: 'published',
      start_at: '2026-06-03 09:00:00',
      end_at: '2026-06-04 10:00:00',
      registration_opens_at: null,
      registration_closes_at: null,
      attendance_enabled: 1,
      attendance_frequency: 'once_per_day',
      registration_required: 0,
      organization_name: 'Test Organization',
    },
    sessions: [{
      id: SESSION_ID,
      event_id: EVENT_ID,
      session_key: 'day-2026-06-03',
      session_type: 'day',
      session_date: '2026-06-03',
      scheduled_start_at: '2026-06-03 09:00:00',
      scheduled_end_at: '2026-06-04 00:00:00',
      status: 'open',
      is_legacy_import: 0,
      opened_at: '2026-06-03 09:00:00',
      opened_by_user_id: ACTOR_ID,
      closed_at: null,
      closed_by_user_id: null,
    }, {
      id: SECOND_SESSION_ID,
      event_id: EVENT_ID,
      session_key: 'day-2026-06-04',
      session_type: 'day',
      session_date: '2026-06-04',
      scheduled_start_at: '2026-06-04 00:00:00',
      scheduled_end_at: '2026-06-04 10:00:00',
      status: 'open',
      is_legacy_import: 0,
      opened_at: '2026-06-04 00:00:00',
      opened_by_user_id: ACTOR_ID,
      closed_at: null,
      closed_by_user_id: null,
    }],
    tokens: [],
    nextTokenId: 1,
  };
}

function activeTokens(store, sessionId) {
  return store.tokens.filter((token) => (
    Number(token.session_id) === Number(sessionId) && !token.revoked_at
  ));
}

function connectionFor(store) {
  return {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      if (sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }], []];
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
        return [[{ id: ORGANIZATION_ID }], []];
      }
      if (sql.includes('FROM events e')) return [[{ ...store.event }], []];
      if (sql.includes('FROM event_attendance_sessions') && sql.includes('WHERE id = ?')) {
        const session = store.sessions.find((row) => Number(row.id) === Number(params[0]));
        return [session ? [{ ...session }] : [], []];
      }
      if (sql.includes('FROM event_attendance_sessions') && sql.includes('WHERE event_id = ?')) {
        return [store.sessions.map((session) => ({
          ...session,
          active_qr_created_at: activeTokens(store, session.id)
            .map((token) => token.created_at)
            .filter(Boolean)
            .sort()
            .pop() || null,
        })), []];
      }
      if (sql.includes('SELECT id FROM event_attendance_qr_tokens')) {
        return [activeTokens(store, params[0]).map(({ id }) => ({ id })), []];
      }
      if (sql.includes('UPDATE event_attendance_qr_tokens')) {
        for (const token of activeTokens(store, params[1])) {
          token.revoked_at = '2026-06-03 10:00:00';
          token.revoked_by_user_id = params[0];
        }
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('INSERT INTO event_attendance_qr_tokens')) {
        const [sessionId, tokenHash, qrDataCiphertext, createdByUserId] = params;
        const id = store.nextTokenId++;
        store.tokens.push({
          id,
          session_id: sessionId,
          token_hash: tokenHash,
          qr_data_ciphertext: qrDataCiphertext,
          created_by_user_id: createdByUserId,
          created_at: `2026-06-03 10:00:0${id}`,
          revoked_at: null,
        });
        return [{ insertId: id }, []];
      }
      if (sql.includes("SET status = 'closed'")) {
        const session = store.sessions.find((row) => Number(row.id) === Number(params[1]));
        if (session) session.status = 'closed';
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }, []];
      if (sql.includes('FROM event_attendance_qr_tokens qr')) {
        const token = store.tokens.find((row) => (
          row.token_hash === params[0] && !row.revoked_at
        ));
        return [token ? [{ session_id: SESSION_ID }] : [], []];
      }
      throw new Error(`Unexpected attendance connection query: ${sql}`);
    },
  };
}

function installStore(t, store) {
  const originalGetConnection = pool.getConnection;
  const originalExecute = pool.execute;
  pool.getConnection = async () => connectionFor(store);
  pool.execute = async (sql, params = []) => {
    if (sql.includes('COUNT(*) AS total_checkins')) {
      return [[{ total_checkins: 0, unique_attendees: 0, historical_unique_attendees: 0 }], []];
    }
    if (sql.includes('COUNT(*) AS total_rows')) return [[{ total_rows: 0 }], []];
    if (sql.includes('ORDER BY event_day ASC')) return [[], []];
    if (sql.includes('SELECT s.session_date, s.session_type, r.id')) return [[], []];
    if (sql.includes('SELECT s.event_id')) {
      return [[{
        event_id: EVENT_ID,
        registered_count: 0,
        present_count: 0,
        excused_count: 0,
        historical_checkin_count: 0,
      }], []];
    }
    if (sql.includes('SELECT r.id, r.student_id_snapshot')) return [[], []];
    if (sql.includes('SELECT qr_data_ciphertext FROM event_attendance_qr_tokens')) {
      const token = activeTokens(store, params[0])[0];
      return [token ? [{ qr_data_ciphertext: token.qr_data_ciphertext }] : [], []];
    }
    throw new Error(`Unexpected attendance pool query: ${sql}`);
  };
  t.after(() => {
    pool.getConnection = originalGetConnection;
    pool.execute = originalExecute;
  });
}

async function loadAttendancePage(sessionId) {
  return getAttendanceManagementPageData(
    ORGANIZATION_ID,
    EVENT_ID,
    ACTOR_ID,
    sessionId ? { sessionId: String(sessionId) } : {},
  );
}

async function generateQr(sessionId = SESSION_ID) {
  return generateAttendanceQr({
    organizationId: ORGANIZATION_ID,
    eventId: EVENT_ID,
    sessionId,
    actorId: ACTOR_ID,
    checkInOrigin: 'https://orbit.example.test',
  });
}

test('QR refreshes and page reopens restore the same persisted image until explicit regeneration', async (t) => {
  const store = createStore();
  installStore(t, store);

  const generated = await generateQr(SECOND_SESSION_ID);
  const originalToken = store.tokens[0];
  assert.equal(store.tokens.length, 1);
  assert.equal(originalToken.revoked_at, null);

  const firstReload = await loadAttendancePage();
  const reopenedPage = await loadAttendancePage();
  assert.equal(firstReload.selectedSession.id, String(SECOND_SESSION_ID));
  assert.equal(firstReload.qrActive, true);
  assert.equal(firstReload.qrDataUrl, generated.dataUrl);
  assert.equal(reopenedPage.qrDataUrl, generated.dataUrl);
  assert.equal(store.tokens.length, 1);
  assert.equal(store.tokens[0].token_hash, originalToken.token_hash);

  const regenerated = await generateQr(SECOND_SESSION_ID);
  assert.notEqual(store.tokens[1].token_hash, originalToken.token_hash);
  assert.ok(originalToken.revoked_at);
  assert.equal(store.tokens[1].revoked_at, null);
  const afterRegenerationReload = await loadAttendancePage();
  assert.equal(afterRegenerationReload.qrDataUrl, regenerated.dataUrl);
  assert.equal(store.tokens.length, 2);
});

test('ending a session hides its QR, rejects the old token, and prevents further generation', async (t) => {
  const store = createStore();
  installStore(t, store);
  const knownToken = 'A'.repeat(43);
  store.tokens.push({
    id: store.nextTokenId++,
    session_id: SESSION_ID,
    token_hash: createHash('sha256').update(knownToken).digest('hex'),
    qr_data_ciphertext: Buffer.from('not used after the session is closed'),
    revoked_at: null,
  });

  await closeAttendanceSession({
    organizationId: ORGANIZATION_ID,
    eventId: EVENT_ID,
    sessionId: SESSION_ID,
    actorId: ACTOR_ID,
  });

  assert.equal(store.sessions[0].status, 'closed');
  assert.equal(activeTokens(store, SESSION_ID).length, 0);
  const closedPage = await loadAttendancePage(SESSION_ID);
  assert.equal(closedPage.qrActive, false);
  assert.equal(closedPage.qrDataUrl, null);
  await assert.rejects(
    generateQr(SESSION_ID),
    (error) => error instanceof EventAttendanceError && error.status === 409,
  );
  await assert.rejects(
    checkInWithQr(knownToken, 501),
    (error) => error instanceof EventAttendanceError && error.status === 404,
  );
});
