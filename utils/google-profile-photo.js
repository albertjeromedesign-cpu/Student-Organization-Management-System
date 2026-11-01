function normalizeGoogleProfilePhotoUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (hostname !== 'googleusercontent.com' && !hostname.endsWith('.googleusercontent.com'))
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

module.exports = { normalizeGoogleProfilePhotoUrl };
