const SYSTEM_PERMISSION_KEYS = Object.freeze([
  'system.user_manage',
  'system.organization_manage',
  'system.audit_view',
  'system.permission_manage',
]);

const ORGANIZATION_PERMISSION_KEYS = Object.freeze([
  'organization.membership_manage',
  'organization.branding_manage',
  'organization.minutes_view',
  'organization.minutes_manage',
  'organization.event_view',
  'organization.document_view',
  'organization.document_leadership_view',
  'organization.document_upload',
  'organization.document_manage',
  'organization.event_create',
  'organization.event_edit',
  'organization.event_delete',
  'organization.event_submit',
  'organization.event_cancel',
  'organization.event_attendance_manage',
  'organization.audit_view',
]);

const GLOBAL_PERMISSION_KEYS = SYSTEM_PERMISSION_KEYS;

const PERMISSION_DETAILS = Object.freeze({
  'system.user_manage': { label: 'Manage user accounts', description: 'Create, update, suspend, and remove user accounts.' },
  'system.organization_manage': { label: 'Manage organizations', description: 'Create and administer recognized organizations, academic years, position hierarchies, and yearly officer directories.' },
  'system.audit_view': { label: 'View system audit logs', description: 'Read security and administrative audit records.' },
  'system.permission_manage': { label: 'Manage permission assignments', description: 'Grant or revoke supported permissions through system administration.' },
  'organization.membership_manage': { label: 'Manage organization membership', description: 'Change membership status or positions where authorized.' },
  'organization.branding_manage': { label: 'Manage organization branding', description: 'Update organization branding when assigned to an active academic year.' },
  'organization.minutes_view': { label: 'View organization meeting minutes', description: 'View and download official meeting minutes within an active organization membership.' },
  'organization.minutes_manage': { label: 'Upload organization meeting minutes', description: 'Upload official PDF or DOCX minutes as an active organization member. Also requires View organization meeting minutes.' },
  'organization.event_view': { label: 'View organization events', description: 'Read event details in your organization.' },
  'organization.document_view': { label: 'View organization documents', description: 'List and download organization documents allowed by their visibility settings.' },
  'organization.document_leadership_view': { label: 'View leadership-only documents', description: 'View documents marked for organization leadership. Also requires View organization documents.' },
  'organization.document_upload': { label: 'Upload organization documents', description: 'Upload files to any existing organization document category. Also requires View organization documents.' },
  'organization.document_manage': { label: 'Legacy document management', description: 'Retained for compatibility; deleting uploaded files requires Upload organization documents.' },
  'organization.event_create': { label: 'Create events', description: 'Create organization event drafts. Also requires View organization events.' },
  'organization.event_edit': { label: 'Edit events', description: 'Edit eligible organization event drafts. Also requires View organization events.' },
  'organization.event_delete': { label: 'Delete event drafts', description: 'Delete eligible event drafts. Also requires View organization events.' },
  'organization.event_submit': { label: 'Publish events', description: 'Publish eligible organization events directly. Also requires View organization events and active organization membership.' },
  'organization.event_cancel': { label: 'Cancel events', description: 'Cancel eligible pending or published events. Also requires View organization events.' },
  'organization.event_attendance_manage': { label: 'Manage event attendance', description: 'Open attendance sessions, manage QR check-in, and view or export attendance records. Also requires View organization events.' },
  'organization.audit_view': { label: 'View organization audit logs', description: 'Read activity and audit records for this organization.' },
});

const PERMISSION_DEPENDENCIES = Object.freeze({
  'organization.document_upload': Object.freeze(['organization.document_view']),
  'organization.document_manage': Object.freeze(['organization.document_view']),
  'organization.document_leadership_view': Object.freeze(['organization.document_view']),
  'organization.minutes_manage': Object.freeze(['organization.minutes_view']),
  'organization.event_create': Object.freeze(['organization.event_view']),
  'organization.event_edit': Object.freeze(['organization.event_view']),
  'organization.event_delete': Object.freeze(['organization.event_view']),
  'organization.event_submit': Object.freeze(['organization.event_view']),
  'organization.event_cancel': Object.freeze(['organization.event_view']),
  'organization.event_attendance_manage': Object.freeze(['organization.event_view']),
});

function findPermissionDependencyViolations(permissionKeys) {
  const enabled = new Set(permissionKeys);
  return Object.entries(PERMISSION_DEPENDENCIES).flatMap(([permission, dependencies]) =>
    enabled.has(permission)
      ? dependencies.filter((dependency) => !enabled.has(dependency)).map((dependency) => ({ permission, dependency }))
      : []
  );
}

module.exports = {
  GLOBAL_PERMISSION_KEYS,
  SYSTEM_PERMISSION_KEYS,
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DETAILS,
  PERMISSION_DEPENDENCIES,
  findPermissionDependencyViolations,
};
