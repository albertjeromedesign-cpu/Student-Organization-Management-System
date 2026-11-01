function isPathWithin(pathname, route) {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function resolveActiveNav(pathname) {
  const url = new URL(pathname, 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/') return 'home';
  if (path === '/login') return 'signin';
  if (path === '/register') return 'register';
  if (isPathWithin(path, '/admin/event-publications')) return 'admin-event-publications';
  if (
    isPathWithin(path, '/admin/organization-academic-years')
    || /^\/admin\/organizations\/\d+\/academic-years(?:\/|$)/.test(path)
  ) return 'admin-organization-academic-years';
  if (isPathWithin(path, '/admin/organizations')) return 'admin-organizations';
  if (isPathWithin(path, '/admin/users')) return 'admin-users';
  if (path === '/admin') return 'admin-dashboard';

  if (isPathWithin(path, '/student/notifications')) return 'notifications';
  if (isPathWithin(path, '/student/membership-applications')) return 'membership-applications';
  if (isPathWithin(path, '/student/participation')) return 'participation';
  if (isPathWithin(path, '/student/profile')) return 'profile';
  if (isPathWithin(path, '/student/activities')) return 'activities';
  if (isPathWithin(path, '/student/organizations')) return 'organizations';
  if (isPathWithin(path, '/student/dashboard')) return 'dashboard';
  if (isPathWithin(path, '/notifications')) return 'notifications';

  if (/^\/organizations\/\d+\/events\/new$/.test(path)) return 'workspace-event-create';
  if (/^\/organizations\/\d+\/events\/\d+\/registrations(?:\/|$)/.test(path)) {
    return 'workspace-event-registrations';
  }
  if (/^\/organizations\/\d+\/events$/.test(path)) {
    if (url.searchParams.get('section') === 'registrations') return 'workspace-event-registrations';
    if (url.searchParams.get('section') === 'drafts') return 'workspace-event-drafts';
  }

  const workspaceMatch = path.match(/^\/organizations\/\d+\/(workspace|members|applications|calendar|events|tasks|my-tasks|documents|minutes)(?:\/|$)/);
  if (workspaceMatch) return `workspace-${workspaceMatch[1]}`;

  return null;
}

const BREADCRUMB_LABELS = Object.freeze({
  about: 'About ORBIT',
  activities: 'Activities',
  admin: 'Administration',
  calendar: 'Calendar',
  documents: 'Documents',
  events: 'Events',
  governance: 'Governance',
  login: 'Sign in',
  members: 'Members',
  notifications: 'Notifications',
  organizations: 'Organizations',
  participation: 'Participation',
  proposals: 'Activity record',
  'event-publications': 'Event publication review',
  profile: 'Profile',
  register: 'Register',
  ssc: 'SSC',
  student: 'Student portal',
  tasks: 'Tasks',
  users: 'User accounts',
  workspace: 'Overview',
  minutes: 'Meeting minutes',
  'my-tasks': 'My Tasks',
});

function resolveBreadcrumbs(pathname, currentUser) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return [];

  const segments = path.split('/').filter(Boolean);
  const breadcrumbs = [];
  const organizationMemberships = currentUser && Array.isArray(currentUser.memberships)
    ? currentUser.memberships
    : [];
  const accumulated = [];

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const previous = segments[index - 1];
    const next = segments[index + 1];

    if (segment === 'organizations' && /^\d+$/.test(next || '')) {
      accumulated.push(segment);
      continue;
    }
    accumulated.push(segment);

    if (segment === 'workspace' && previous && /^\d+$/.test(previous)) continue;
    if (['student', 'ssc'].includes(segment) && next === 'dashboard') continue;

    let label = BREADCRUMB_LABELS[segment];
    let href = `/${accumulated.join('/')}`;

    if (segment === 'proposals') href = null;
    if (segment === 'student') href = '/student/dashboard';

    if (/^\d+$/.test(segment) && previous === 'organizations') {
      const membership = organizationMemberships.find((item) => Number(item.organization_id) === Number(segment));
      label = membership ? membership.organization_name : `Organization #${segment}`;
      href = path.startsWith('/student/organizations/')
        ? `/student/organizations/${segment}`
        : `/organizations/${segment}/workspace`;
      if (path === href) href = null;
    } else if (/^\d+$/.test(segment)) {
      const collectionLabels = {
        activities: 'Activity',
        applications: 'Application',
        documents: 'Document',
        events: 'Event',
        proposals: 'Activity record',
        organizations: 'Organization',
        users: 'User',
        notifications: 'Notification',
        tasks: 'Task',
        'my-tasks': 'Task',
      };
      const collectionLabel = collectionLabels[previous];
      if (!collectionLabel) continue;
      label = `${collectionLabel} #${segment}`;
    } else if (segment === 'create' || segment === 'new') {
      label = segment === 'create' ? 'Create' : 'New';
    } else if (segment === 'edit') {
      label = 'Edit';
    } else if (!label) {
      label = segment.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
    }

    breadcrumbs.push({ label, href });
  }

  if (breadcrumbs.length) breadcrumbs[breadcrumbs.length - 1].href = null;
  return breadcrumbs;
}

module.exports = { resolveActiveNav, resolveBreadcrumbs };
