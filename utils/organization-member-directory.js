const QUERY_KEYS = ['academicYearId', 'keyword', 'position', 'page'];

function buildOrganizationMemberDirectoryUrl(organizationId, query = {}) {
  const organization = Number(organizationId);
  if (!Number.isSafeInteger(organization) || organization <= 0) {
    throw new TypeError('A valid organization ID is required.');
  }

  const params = new URLSearchParams();
  QUERY_KEYS.forEach((key) => {
    const value = query[key];
    if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) {
      params.set(key, String(value));
    }
  });
  const pathname = `/organizations/${organization}/members`;
  const queryString = params.toString();
  return queryString ? `${pathname}?${queryString}` : pathname;
}

function getOrganizationMemberDirectoryReturnUrl(organizationId, returnTo, fallbackQuery = {}) {
  const organization = Number(organizationId);
  const expectedPath = `/organizations/${organization}/members`;
  const fallback = buildOrganizationMemberDirectoryUrl(organization, fallbackQuery);
  if (typeof returnTo !== 'string' || !returnTo) return fallback;

  const origin = 'https://orbit.invalid';
  let parsed;
  try {
    parsed = new URL(returnTo, origin);
  } catch {
    return fallback;
  }
  if (parsed.origin !== origin || parsed.pathname !== expectedPath) return fallback;

  const query = {};
  QUERY_KEYS.forEach((key) => {
    const value = parsed.searchParams.get(key);
    if (value !== null) query[key] = value;
  });
  return buildOrganizationMemberDirectoryUrl(organization, query);
}

module.exports = {
  buildOrganizationMemberDirectoryUrl,
  getOrganizationMemberDirectoryReturnUrl,
};
