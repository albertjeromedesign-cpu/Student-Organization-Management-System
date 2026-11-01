const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const REQUIRED_VARIABLES = ['DB_HOST', 'DB_USER', 'DB_NAME'];

class ConfigError extends Error {
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function readInteger(name, fallback, problems, { min = 1, max = 65535 } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name} must be a whole number between ${min} and ${max} (received "${raw}").`);
    return fallback;
  }
  return value;
}

let cachedConfig = null;

function resolveGoogleOAuthConfig(environment = process.env) {
  const clientId = (environment.GOOGLE_OAUTH_CLIENT_ID || environment.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (environment.GOOGLE_OAUTH_CLIENT_SECRET || environment.GOOGLE_CLIENT_SECRET || '').trim();
  const redirectUri = (environment.GOOGLE_OAUTH_REDIRECT_URI || environment.GOOGLE_CALLBACK_URL || '').trim();
  const allowedDomains = (environment.GOOGLE_OAUTH_ALLOWED_DOMAINS || environment.GOOGLE_ALLOWED_DOMAINS || '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  const missingSettings = [];
  if (!clientId) missingSettings.push('GOOGLE_OAUTH_CLIENT_ID (or GOOGLE_CLIENT_ID)');
  if (!clientSecret) missingSettings.push('GOOGLE_OAUTH_CLIENT_SECRET (or GOOGLE_CLIENT_SECRET)');
  if (!redirectUri) missingSettings.push('GOOGLE_OAUTH_REDIRECT_URI (or GOOGLE_CALLBACK_URL)');
  if (!allowedDomains.length) {
    missingSettings.push('GOOGLE_OAUTH_ALLOWED_DOMAINS (or GOOGLE_ALLOWED_DOMAINS)');
  }

  return {
    clientId,
    clientSecret,
    redirectUri,
    allowedDomains,
    missingSettings,
    enabled: missingSettings.length === 0,
  };
}

/**
 * Reads and validates environment variables once.
 * Throws a ConfigError listing every problem so they can all be fixed in one go.
 * Secrets are never included in error messages.
 */
function loadConfig() {
  if (cachedConfig) return cachedConfig;

  const problems = [];

  for (const name of REQUIRED_VARIABLES) {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
      problems.push(`${name} is required but is missing or empty. Check your .env file.`);
    }
  }

  const nodeEnv = (process.env.NODE_ENV || 'development').trim();
  const isProduction = nodeEnv === 'production';
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();
  const documentStoragePath = path.resolve(
    __dirname,
    '..',
    (process.env.ORG_DOCUMENT_STORAGE_PATH || 'private-storage/organization-documents').trim()
  );
  const publicPath = path.resolve(__dirname, '..', 'public');
  const storageRelativeToPublic = path.relative(publicPath, documentStoragePath);
  if (
    storageRelativeToPublic === '' ||
    (!storageRelativeToPublic.startsWith(`..${path.sep}`) &&
      storageRelativeToPublic !== '..' &&
      !path.isAbsolute(storageRelativeToPublic))
  ) {
    problems.push('ORG_DOCUMENT_STORAGE_PATH must resolve outside the public static directory.');
  }

  if (isProduction) {
    if (!sessionSecret) {
      problems.push('SESSION_SECRET is required in production.');
    } else if (sessionSecret.length < 32) {
      problems.push('SESSION_SECRET must be at least 32 characters in production.');
    }
  }

  const config = {
    nodeEnv,
    isProduction,
    port: readInteger('PORT', 3000, problems),
    trustProxy: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1',
    db: {
      host: (process.env.DB_HOST || '').trim(),
      port: readInteger('DB_PORT', 3306, problems),
      user: (process.env.DB_USER || '').trim(),
      // An empty password is valid for some local MySQL installs.
      password: process.env.DB_PASSWORD || '',
      database: (process.env.DB_NAME || '').trim(),
      connectionLimit: readInteger('DB_CONNECTION_LIMIT', 10, problems, { max: 200 }),
    },
    session: {
      secret: sessionSecret || 'insecure-dev-only-secret-change-in-production-min32chars',
      cookieName: (process.env.SESSION_COOKIE_NAME || 'cspc_orbit_sid').trim(),
      maxAgeMs: readInteger('SESSION_MAX_AGE_MS', 86400000, problems, { min: 60000, max: 2592000000 }),
    },
    documents: {
      storagePath: documentStoragePath,
      maxFileBytes: readInteger('ORG_DOCUMENT_MAX_BYTES', 10485760, problems, {
        min: 1024,
        max: 52428800,
      }),
    },
    seed: {
      adminEmail: (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase(),
      adminPassword: process.env.SEED_ADMIN_PASSWORD || '',
    },
    googleOAuth: resolveGoogleOAuthConfig(),
  };
  const invalidGoogleDomains = config.googleOAuth.allowedDomains.filter(
    (domain) => !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)
  );
  if (invalidGoogleDomains.length) {
    problems.push('GOOGLE_OAUTH_ALLOWED_DOMAINS must contain comma-separated DNS domains.');
  }
  if (config.googleOAuth.redirectUri) {
    let redirect;
    try {
      redirect = new URL(config.googleOAuth.redirectUri);
    } catch {
      problems.push('GOOGLE_OAUTH_REDIRECT_URI must be an absolute HTTP(S) URL.');
    }
    if (redirect && !['http:', 'https:'].includes(redirect.protocol)) {
      problems.push('GOOGLE_OAUTH_REDIRECT_URI must use HTTP or HTTPS.');
    }
    if (isProduction && redirect && redirect.protocol !== 'https:') {
      problems.push('GOOGLE_OAUTH_REDIRECT_URI must use HTTPS in production.');
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);

  cachedConfig = Object.freeze(config);
  return cachedConfig;
}

module.exports = { loadConfig, ConfigError, resolveGoogleOAuthConfig };
