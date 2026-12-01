function isRegistrationRequired(event) {
  return Boolean(event?.registration_opens_at && event?.registration_closes_at);
}

const REGISTRATION_REQUIRED_SQL = '(e.registration_opens_at IS NOT NULL AND e.registration_closes_at IS NOT NULL)';

module.exports = {
  isRegistrationRequired,
  REGISTRATION_REQUIRED_SQL,
};
