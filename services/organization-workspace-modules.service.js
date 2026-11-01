const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { pool } = require('../config/database');
const { loadConfig } = require('../config/env');
const { logAuditEvent } = require('./audit.service');
const { WorkspaceError } = require('./organization-workspace.service');
const { resolveStoredDocumentPath } = require('../utils/document-files');

const MINUTES_MANAGE = 'organization.minutes_manage';
const MINUTES_VIEW = 'organization.minutes_view';
const MINUTES_UPLOAD_POSITIONS = new Set([
  'secretary',
  'executive secretary',
  'vice president for internal affairs',
  'vp for internal affairs',
]);

function isMinutesUploadPosition(positionTitle) {
  if (typeof positionTitle !== 'string') return false;
  const normalizedPosition = positionTitle.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return MINUTES_UPLOAD_POSITIONS.has(normalizedPosition);
}

async function requireMeetingMinutesAccess(executor, organizationId, actorId, access, lock = false) {
  const permissionKey = access === 'manage' ? MINUTES_MANAGE : MINUTES_VIEW;
  const [rows] = await executor.execute(
    `SELECT om.membership_role, om.position_title,
            EXISTS (
              SELECT 1 FROM user_permissions up
              WHERE up.user_id = om.user_id AND up.permission_key = ?
            ) AS has_permission
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
       AND o.organization_status = 'active'
     ${lock ? 'FOR UPDATE' : ''}`,
    [permissionKey, organizationId, actorId]
  );
  const row = rows[0];
  const isOfficer = row && ['officer', 'president'].includes(row.membership_role);
  const hasOfficerPosition = isOfficer
    || (typeof row?.position_title === 'string' && row.position_title.trim().length > 0);
  const hasExplicitPermission = row && Number(row.has_permission) === 1;
  const canManage = row && (
    isMinutesUploadPosition(row.position_title)
    || hasExplicitPermission
  );
  const canView = row && (hasOfficerPosition || hasExplicitPermission);
  if (!row || (access === 'manage' ? !canManage : !canView)) {
    await logAuditEvent({
      actorUserId: actorId,
      action: 'auth.organization_permission_denied',
      targetType: 'organization',
      targetId: organizationId,
      details: { organizationId, permission: permissionKey, positionTitle: row?.position_title || null },
    });
    throw new WorkspaceError(
      access === 'manage'
        ? 'Only the Secretary, Executive Secretary, VP for Internal Affairs, or a member with explicit meeting-minutes management permission can upload minutes.'
        : 'An active organization officer or explicit meeting-minutes permission is required.',
      403
    );
  }
}

function validateMeetingMinutesUpload(input = {}) {
  const values = {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    meetingDate: typeof input.meetingDate === 'string' ? input.meetingDate.trim() : '',
  };
  const errors = {};
  if (!values.title) errors.title = 'Meeting title is required.';
  else if (values.title.length > 255) errors.title = 'Meeting title must be 255 characters or fewer.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.meetingDate)
      || Number.isNaN(Date.parse(`${values.meetingDate}T00:00:00Z`))
      || new Date(`${values.meetingDate}T00:00:00Z`).toISOString().slice(0, 10) !== values.meetingDate) {
    errors.meetingDate = 'Enter a valid meeting date.';
  }
  return { isValid: Object.keys(errors).length === 0, values, errors };
}

async function removeMeetingMinutesFile(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[organization-minutes] Failed to remove an unaccepted upload.', error);
    }
  }
}

async function listMeetingMinutes(organizationId, actorId) {
  await requireMeetingMinutesAccess(pool, organizationId, actorId, 'view');
  const [rows] = await pool.execute(
    `SELECT m.id, m.title, m.meeting_date, m.document_path, m.original_filename,
            m.created_at, m.updated_at, CONCAT(u.first_name, ' ', u.last_name) AS creator_name
     FROM organization_meeting_minutes m
     LEFT JOIN users u ON u.id = m.created_by
     WHERE m.organization_id = ?
     ORDER BY m.meeting_date DESC, m.created_at DESC
     LIMIT 200`,
    [organizationId]
  );
  return rows;
}

async function getMeetingMinutes(organizationId, actorId, minutesId) {
  await requireMeetingMinutesAccess(pool, organizationId, actorId, 'view');
  const [rows] = await pool.execute(
    `SELECT m.id, m.organization_id, m.title, m.meeting_date, m.content,
            m.document_path, m.original_filename, m.mime_type, m.file_size,
            m.created_at, m.updated_at,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name
     FROM organization_meeting_minutes m
     LEFT JOIN users u ON u.id = m.created_by
     WHERE m.id = ? AND m.organization_id = ?
     LIMIT 1`,
    [minutesId, organizationId]
  );
  if (!rows.length) throw new WorkspaceError('Meeting minutes not found.', 404);
  return { minutes: rows[0] };
}

async function verifyMeetingMinutesManage(organizationId, actorId) {
  await requireMeetingMinutesAccess(pool, organizationId, actorId, 'manage');
}

async function createMeetingMinutes({ organizationId, actorId, input, file, ipAddress }) {
  const validation = validateMeetingMinutesUpload(input);
  if (!validation.isValid) throw new WorkspaceError(Object.values(validation.errors)[0], 400);
  if (!file) throw new WorkspaceError('Choose the official meeting minutes PDF or DOCX document.', 400);

  const extension = path.extname(file.originalname).toLowerCase();
  const expectedTypes = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
  const mimeType = expectedTypes[extension];
  let connection;
  let finalPath;
  try {
    if (!mimeType || file.mimetype !== mimeType) {
      throw new WorkspaceError('Upload a PDF or DOCX meeting minutes document.', 400);
    }
    const content = await fs.readFile(file.path);
    if (content.length > loadConfig().documents.maxFileBytes) {
      throw new WorkspaceError('The meeting minutes document exceeds the upload size limit.', 413);
    }
    const isPdf = extension === '.pdf' && content.subarray(0, 5).toString() === '%PDF-';
    const isDocx = extension === '.docx'
      && content.length >= 4
      && content[0] === 0x50 && content[1] === 0x4b
      && content.includes(Buffer.from('[Content_Types].xml'))
      && content.includes(Buffer.from('word/document.xml'));
    if (!isPdf && !isDocx) {
      throw new WorkspaceError('The uploaded file does not contain a valid PDF or DOCX document.', 400);
    }

    const storageDirectory = loadConfig().documents.storagePath;
    const storedFilename = `${randomUUID()}${extension}`;
    finalPath = path.join(storageDirectory, storedFilename);
    const originalFilename = path.posix.basename(file.originalname.replace(/\\/g, '/')).slice(0, 255);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await requireMeetingMinutesAccess(connection, organizationId, actorId, 'manage', true);
    await fs.rename(file.path, finalPath);
    const [result] = await connection.execute(
      `INSERT INTO organization_meeting_minutes
       (organization_id, created_by, title, meeting_date, content, document_path, original_filename, mime_type, file_size)
       VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)`,
      [organizationId, actorId, validation.values.title, validation.values.meetingDate,
        storedFilename, originalFilename, mimeType, file.size]
    );
    await logAuditEvent({
      actorUserId: actorId,
      action: 'organization.minutes.uploaded',
      targetType: 'organization_meeting_minutes',
      targetId: result.insertId,
      details: {
        organizationId,
        title: validation.values.title,
        meetingDate: validation.values.meetingDate,
        originalFilename,
        fileSize: file.size,
      },
      ipAddress,
      connection,
    });
    await connection.commit();
    return result.insertId;
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('[organization-minutes] Failed to roll back a minutes upload.', rollbackError);
      }
    }
    await removeMeetingMinutesFile(file.path);
    if (finalPath) await removeMeetingMinutesFile(finalPath);
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

async function getMeetingMinutesDocument(organizationId, actorId, minutesId) {
  await requireMeetingMinutesAccess(pool, organizationId, actorId, 'view');
  const [rows] = await pool.execute(
    `SELECT document_path, original_filename, mime_type
     FROM organization_meeting_minutes
     WHERE id = ? AND organization_id = ?
     LIMIT 1`,
    [minutesId, organizationId]
  );
  if (!rows.length) throw new WorkspaceError('Meeting minutes not found.', 404);
  if (!rows[0].document_path) throw new WorkspaceError('This historical meeting record has no uploaded document.', 404);
  let filePath;
  try {
    filePath = await resolveStoredDocumentPath(rows[0].document_path, rows[0].original_filename);
  } catch (error) {
    if (error instanceof TypeError) throw new WorkspaceError('Meeting minutes document not found.', 404);
    throw error;
  }
  return { ...rows[0], filePath };
}

module.exports = {
  listMeetingMinutes,
  getMeetingMinutes,
  createMeetingMinutes,
  verifyMeetingMinutesManage,
  getMeetingMinutesDocument,
  isMinutesUploadPosition,
  validateMeetingMinutesUpload,
};
