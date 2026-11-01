const { OAuth2Client } = require('google-auth-library');
const crypto = require('node:crypto');
const { loadConfig } = require('../config/env');
const { normalizeGoogleProfilePhotoUrl } = require('../utils/google-profile-photo');

const config = loadConfig().googleOAuth;
let client = null;
let initializationFailed = false;
if (config.enabled) {
  try {
    client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
  } catch (error) {
    initializationFailed = true;
    console.error(`[google-oauth] OAuth client initialization failed (${error.name || 'Error'}).`);
  }
}

class GoogleOAuthError extends Error {
  constructor(message, code = 'GOOGLE_AUTH_FAILED') {
    super(message);
    this.name = 'GoogleOAuthError';
    this.code = code;
  }
}

function isEnabled() {
  return Boolean(client) && !initializationFailed;
}

async function createAuthorizationRequest() {
  if (!isEnabled()) {
    throw new GoogleOAuthError('Google sign-in is unavailable.', 'GOOGLE_AUTH_UNAVAILABLE');
  }

  try {
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const hostedDomain = config.allowedDomains.length === 1 ? config.allowedDomains[0] : undefined;
    const url = client.generateAuthUrl({
      access_type: 'online',
      scope: ['openid', 'email', 'profile'],
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
      ...(hostedDomain ? { hd: hostedDomain } : {}),
    });
    return { url, state, nonce, codeVerifier };
  } catch (error) {
    console.error(`[google-oauth] Authorization request initialization failed (${error.name || 'Error'}).`);
    throw new GoogleOAuthError('Google sign-in is unavailable.', 'GOOGLE_AUTH_UNAVAILABLE');
  }
}

function isAllowedDomain(email, hostedDomain, allowedDomains = config.allowedDomains) {
  if (typeof email !== 'string' || typeof hostedDomain !== 'string') return false;
  const emailDomain = email.trim().toLowerCase().split('@').pop();
  const tokenDomain = hostedDomain.trim().toLowerCase();
  return Boolean(
    emailDomain &&
    emailDomain === tokenDomain &&
    allowedDomains.includes(emailDomain)
  );
}

async function exchangeCode({ code, codeVerifier, nonce }) {
  if (!isEnabled()) throw new GoogleOAuthError('Google sign-in is unavailable.', 'GOOGLE_AUTH_UNAVAILABLE');
  if (typeof code !== 'string' || !code || typeof codeVerifier !== 'string' || !nonce) {
    throw new GoogleOAuthError('The Google sign-in response is invalid.');
  }

  let payload;
  try {
    const { tokens } = await client.getToken({
      code,
      codeVerifier,
      redirect_uri: config.redirectUri,
    });
    if (!tokens.id_token) throw new GoogleOAuthError('Google did not return a verified identity token.');
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.clientId,
    });
    payload = ticket.getPayload();
  } catch (error) {
    if (error instanceof GoogleOAuthError) throw error;
    throw new GoogleOAuthError('Google authentication could not be verified.');
  }
  if (
    !payload ||
    typeof payload.sub !== 'string' ||
    typeof payload.email !== 'string' ||
    payload.email_verified !== true ||
    typeof payload.nonce !== 'string' ||
    payload.nonce !== nonce
  ) {
    throw new GoogleOAuthError('Use a verified CSPC-issued Google Workspace account.');
  }
  if (!isAllowedDomain(payload.email, payload.hd)) {
    throw new GoogleOAuthError('Use a verified CSPC-issued Google Workspace account.', 'GOOGLE_DOMAIN_REJECTED');
  }

  return {
    subject: payload.sub,
    email: payload.email.trim().toLowerCase(),
    firstName: typeof payload.given_name === 'string' ? payload.given_name.trim() : '',
    lastName: typeof payload.family_name === 'string' ? payload.family_name.trim() : '',
    name: typeof payload.name === 'string' ? payload.name.trim() : '',
    profilePhotoUrl: normalizeGoogleProfilePhotoUrl(payload.picture),
  };
}

module.exports = {
  GoogleOAuthError,
  createAuthorizationRequest,
  exchangeCode,
  isAllowedDomain,
  isEnabled,
};
