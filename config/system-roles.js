const SYSTEM_ROLES = Object.freeze([
  {
    name: 'student',
    description: 'Student member of the CSPC campus community',
  },
  {
    name: 'organization_member',
    description: 'Active member of a recognized student organization',
  },
  {
    name: 'system_admin',
    description: 'System administrator responsible for platform management',
  },
]);

const SYSTEM_ROLE_NAMES = Object.freeze(SYSTEM_ROLES.map((role) => role.name));

function isSystemRoleName(roleName) {
  return SYSTEM_ROLE_NAMES.includes(roleName);
}

module.exports = {
  SYSTEM_ROLES,
  SYSTEM_ROLE_NAMES,
  isSystemRoleName,
};
