const ExcelJS = require('exceljs');
const {
  EventAttendanceError,
  checkInWithQr,
  closeAttendanceSession,
  generateAttendanceQr,
  getCheckInConfirmation,
  getAttendanceExportData,
  getAttendanceManagementPageData,
  getSessionAttendanceLogs,
  openAttendanceSession,
} = require('../services/event-attendance.service');

function isJsonRequest(req) {
  return req.get('x-requested-with') === 'XMLHttpRequest'
    || (req.get('accept') || '').includes('application/json');
}

function attendancePageOptions(req, data, overrides = {}) {
  return {
    ...data,
    organization: req.currentOrganization,
    csrfToken: req.csrfToken(),
    qrDataUrl: data.qrDataUrl || null,
    extraStyles: ['/css/organization.css', '/css/event-attendance.css'],
    extraScripts: ['/js/event-attendance-management.js'],
    pageTitle: `Manage Attendance | ${data.event.title || 'Event'} | ${req.currentOrganization.name}`,
    ...overrides,
  };
}

async function showAttendance(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const data = await getAttendanceManagementPageData(
      req.currentOrganization.id,
      req.params.eventId,
      req.currentUser.id,
      req.query,
    );
    return res.renderPage('organization/event-attendance', attendancePageOptions(req, data));
  } catch (error) {
    return next(error);
  }
}

function attendanceReturnPath(req, sessionId) {
  const sessionQuery = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
  return `/organizations/${req.currentOrganization.id}/events/${req.params.eventId}/attendance${sessionQuery}`;
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

async function runSessionAction(req, res, next, action, successMessage) {
  try {
    const input = {
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      sessionId: req.params.sessionId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    };
    const result = action === 'open'
      ? await openAttendanceSession(input)
      : await closeAttendanceSession(input);
    if (isJsonRequest(req)) {
      res.set('Cache-Control', 'no-store');
      return res.json(result);
    }
    setFlash(req, 'success', successMessage);
    return res.redirect(attendanceReturnPath(req, result.sessionId));
  } catch (error) {
    if (error instanceof EventAttendanceError && [400, 403, 404, 409].includes(error.status)) {
      if (isJsonRequest(req)) return res.status(error.status).json({ error: error.message });
      setFlash(req, 'error', error.message);
      return res.redirect(attendanceReturnPath(req, req.params.sessionId));
    }
    return next(error);
  }
}

async function processOpenSession(req, res, next) {
  return runSessionAction(req, res, next, 'open', 'Attendance session opened.');
}

async function processCloseSession(req, res, next) {
  return runSessionAction(req, res, next, 'close', 'Attendance session ended. Its QR code has been revoked.');
}

async function processGenerateQr(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const host = req.get('host');
    if (!host) throw new EventAttendanceError('The attendance check-in origin is unavailable.', 500);
    const result = await generateAttendanceQr({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      sessionId: req.params.sessionId,
      actorId: req.currentUser.id,
      checkInOrigin: `${req.protocol}://${host}`,
      ipAddress: req.ip,
    });
    if (isJsonRequest(req)) return res.json(result);
    const data = await getAttendanceManagementPageData(
      req.currentOrganization.id,
      req.params.eventId,
      req.currentUser.id,
      { ...req.query, sessionId: result.sessionId },
    );
    return res.renderPage(
      'organization/event-attendance',
      attendancePageOptions(req, data, { qrDataUrl: result.dataUrl }),
    );
  } catch (error) {
    if (error instanceof EventAttendanceError && [400, 403, 404, 409].includes(error.status)) {
      if (isJsonRequest(req)) return res.status(error.status).json({ error: error.message });
      setFlash(req, 'error', error.message);
      return res.redirect(attendanceReturnPath(req, req.params.sessionId));
    }
    return next(error);
  }
}

async function getLiveLogs(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const result = await getSessionAttendanceLogs(
      req.currentOrganization.id,
      req.params.eventId,
      req.params.sessionId,
      req.currentUser.id,
      req.query.sinceId,
    );
    return res.json(result);
  } catch (error) {
    if (error instanceof EventAttendanceError && [400, 403, 404, 409].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    return next(error);
  }
}

function dateTimeText(value) {
  if (!value) return '';
  return value instanceof Date ? value.toLocaleString() : String(value);
}

function attendanceEventDateRange(event) {
  return `${dateTimeText(event.start_at)} – ${dateTimeText(event.end_at)}`;
}

function exportMetadata(data) {
  return [
    ['Event', data.event.title || 'Untitled event'],
    ['Organization', data.event.organization_name],
    ['Event dates', attendanceEventDateRange(data.event)],
    ['Attendance frequency', data.event.attendance_frequency],
    ['Report', data.reportLabel],
    ['Generated', dateTimeText(data.generatedAt)],
  ];
}

function reportColumns(data) {
  if (data.event.attendance_frequency === 'multiple_per_day' && data.report !== 'session') {
    const columns = [
      ['student_id', 'Student ID'],
      ['student_name', 'Student name'],
      ['email', 'Email'],
      ['department_name', 'College / department'],
      ['event_day', 'Event day'],
      ['morning_status', 'AM status'],
      ['morning_checked_in_at', 'AM check-in time'],
      ['afternoon_status', 'PM status'],
      ['afternoon_checked_in_at', 'PM check-in time'],
      ['attendance_status', 'Overall attendance'],
    ];
    if (data.registrationRequired) {
      columns.splice(4, 0, ['registration_status', 'Registration status']);
    }
    return columns;
  }
  const columns = [
    ['student_id', 'Student ID'],
    ['student_name', 'Student name'],
    ['email', 'Email'],
    ['department_name', 'College / department'],
  ];
  if (data.event.attendance_frequency !== 'once_per_event') {
    columns.push(['event_day', 'Event day']);
  }
  if (data.registrationRequired) {
    columns.push(['registration_status', 'Registration status']);
  }
  columns.push(['attendance_status', 'Attendance status'], ['checked_in_at', 'Check-in time']);
  return columns;
}

function safeCsvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function csvReport(data) {
  const columns = reportColumns(data);
  const metadataRows = exportMetadata(data).map(([label, value]) => [label, value].map(safeCsvCell).join(','));
  const header = columns.map(([, label]) => safeCsvCell(label)).join(',');
  const rows = data.rows.map((row) => columns
    .map(([key]) => safeCsvCell(key.endsWith('_checked_in_at') || key === 'checked_in_at'
      ? dateTimeText(row[key])
      : row[key]))
    .join(','));
  return `\uFEFF${[...metadataRows, '', header, ...rows].join('\r\n')}`;
}

function safeFilename(value, report, extension) {
  const slug = String(value || 'event')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70)
    .toLowerCase() || 'event';
  return `${slug}-attendance-${report}-${new Date().toISOString().slice(0, 10)}.${extension}`;
}

async function loadReportData(req) {
  return getAttendanceExportData(
    req.currentOrganization.id,
    req.params.eventId,
    req.currentUser.id,
    req.query,
  );
}

async function exportAttendanceCsv(req, res, next) {
  try {
    const data = await loadReportData(req);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeFilename(data.event.title, data.report, 'csv')}"`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    return res.send(csvReport(data));
  } catch (error) {
    return next(error);
  }
}

async function exportAttendanceXlsx(req, res, next) {
  try {
    const data = await loadReportData(req);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'CSPC ORBIT';
    workbook.created = data.generatedAt;
    const worksheet = workbook.addWorksheet('Attendance');
    worksheet.columns = reportColumns(data).map(([, header]) => ({
      key: header,
      width: Math.min(42, Math.max(16, header.length + 4)),
    }));
    worksheet.addRow(['CSPC ORBIT Event Attendance Report']);
    worksheet.mergeCells(1, 1, 1, worksheet.columns.length);
    worksheet.getRow(1).font = { bold: true, size: 16 };
    exportMetadata(data).forEach(([label, value]) => {
      worksheet.addRow([label, value]);
    });
    worksheet.addRow([]);
    const headerRow = worksheet.addRow(reportColumns(data).map(([, header]) => header));
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4F46' } };
    data.rows.forEach((row) => {
      worksheet.addRow(reportColumns(data).map(([key]) => dateTimeText(row[key])));
    });
    worksheet.views = [{ state: 'frozen', ySplit: 9 }];
    worksheet.autoFilter = {
      from: { row: 9, column: 1 },
      to: { row: 9, column: reportColumns(data).length },
    };
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${safeFilename(data.event.title, data.report, 'xlsx')}"`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    return await workbook.xlsx.write(res);
  } catch (error) {
    return next(error);
  }
}

async function checkInFromQr(req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  try {
    const result = await checkInWithQr(req.params.token, req.currentUser.id, req.ip);
    return res.status(200).renderPage('student/attendance-check-in-result', {
      pageTitle: result.status === 'checked_in' ? 'Attendance Recorded' : 'Already Checked In',
      result,
    });
  } catch (error) {
    if (error instanceof EventAttendanceError && [400, 403, 404, 409].includes(error.status)) {
      return res.status(error.status).renderPage('student/attendance-check-in-result', {
        pageTitle: 'Attendance Check-in',
        result: { status: 'error', message: error.message },
      });
    }
    return next(error);
  }
}

async function showCheckInConfirmation(req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  try {
    const result = await getCheckInConfirmation(req.params.token, req.currentUser.id);
    return res.renderPage('student/attendance-check-in-result', {
      pageTitle: result.status === 'already_checked_in' ? 'Already Checked In' : 'Confirm Attendance',
      csrfToken: req.csrfToken(),
      result,
    });
  } catch (error) {
    if (error instanceof EventAttendanceError && [400, 403, 404, 409].includes(error.status)) {
      return res.status(error.status).renderPage('student/attendance-check-in-result', {
        pageTitle: 'Attendance Check-in',
        csrfToken: req.csrfToken(),
        result: { status: 'error', message: error.message },
      });
    }
    return next(error);
  }
}

module.exports = {
  checkInFromQr,
  exportAttendanceCsv,
  exportAttendanceXlsx,
  getLiveLogs,
  processCloseSession,
  processGenerateQr,
  processOpenSession,
  reportColumns,
  safeCsvCell,
  showCheckInConfirmation,
  showAttendance,
};
