const MAX_PAGE_SIZE = 200;

function normalizePageSize(value, fallback) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, MAX_PAGE_SIZE);
}

module.exports = { MAX_PAGE_SIZE, normalizePageSize };
