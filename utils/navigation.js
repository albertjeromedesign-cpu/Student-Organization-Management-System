function isPathWithin(pathname, route) {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function resolveActiveNav(pathname) {
  const url = new URL(pathname, 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/') return 'home';
  if (path === '/login') return 'signin';
  if (path === '/register') return 'register';
  if (
    isPathWithin(path, '/admin/organization-academic-years')
    || /^\/admin\/organizations\/\d+\/academic-years(?:\/|$)/.test(path)
  ) return 'admin-organizations';
  if (isPathWithin(path, '/admin/organizations')) return 'admin-organizations';
  if (isPathWithin(path, '/admin/account-recovery')) return 'admin-account-recovery';
  if (isPathWithin(path, '/admin/audit-logs')) return 'admin-audit-logs';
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
  if (/^\/organizations\/\d+\/posts(?:\/|$)/.test(path)) return 'workspace-posts';
  if (/^\/organizations\/\d+\/events\/\d+\/registrations(?:\/|$)/.test(path)) {
    return 'workspace-event-registrations';
  }
  if (/^\/organizations\/\d+\/events$/.test(path)) {
    if (url.searchParams.get('section') === 'registrations') return 'workspace-event-registrations';
    if (url.searchParams.get('section') === 'drafts') return 'workspace-event-drafts';
  }

  const workspaceMatch = path.match(/^\/organizations\/\d+\/(workspace|members|applications|calendar|events|documents|minutes)(?:\/|$)/);
  if (workspaceMatch) return `workspace-${workspaceMatch[1]}`;

  return null;
}

module.exports = { resolveActiveNav };
