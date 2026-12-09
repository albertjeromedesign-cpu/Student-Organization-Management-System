function normalizePersonName(value) {
  if (typeof value !== 'string') return '';

  const normalized = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalized.replace(/(^|[\s\-’'])(\p{L})/gu, (_match, separator, letter) => {
    return `${separator}${letter.toUpperCase()}`;
  });
}

module.exports = { normalizePersonName };
