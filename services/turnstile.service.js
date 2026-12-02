const SITEVERIFY_ENDPOINT = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const REQUEST_TIMEOUT_MS = 5000;

class TurnstileVerificationError extends Error {
  constructor(code) {
    super("Security verification failed.");
    this.name = "TurnstileVerificationError";
    this.code = code;
  }
}

function normalizeHostname(hostname) {
  return typeof hostname === "string"
    ? hostname.trim().toLowerCase().replace(/\.$/, "")
    : "";
}

async function verifyTurnstileToken(
  submittedToken,
  { timeoutMs = REQUEST_TIMEOUT_MS } = {},
) {
  const token =
    typeof submittedToken === "string" ? submittedToken.trim() : "";
  if (!token || token.length > 2048) {
    throw new TurnstileVerificationError("invalid_token");
  }

  const secretKey = (process.env.TURNSTILE_SECRET_KEY || "").trim();
  if (!secretKey) {
    throw new TurnstileVerificationError("not_configured");
  }

  const controller = new AbortController();
  const requestTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : REQUEST_TIMEOUT_MS;
  const timeout = setTimeout(
    () => controller.abort(),
    requestTimeoutMs,
  );

  try {
    const response = await fetch(SITEVERIFY_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        secret: secretKey,
        response: token,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new TurnstileVerificationError("service_unavailable");
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new TurnstileVerificationError("service_unavailable");
    }

    if (!result || result.success !== true) {
      const errorCodes = Array.isArray(result?.["error-codes"])
        ? result["error-codes"]
        : [];
      throw new TurnstileVerificationError(
        errorCodes.includes("timeout-or-duplicate")
          ? "expired_or_reused"
          : "invalid_token",
      );
    }

    const expectedHostname = normalizeHostname(
      process.env.TURNSTILE_EXPECTED_HOSTNAME,
    );
    if (
      expectedHostname &&
      normalizeHostname(result.hostname) !== expectedHostname
    ) {
      throw new TurnstileVerificationError("hostname_mismatch");
    }

    return true;
  } catch (error) {
    if (error instanceof TurnstileVerificationError) throw error;
    throw new TurnstileVerificationError("service_unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  TurnstileVerificationError,
  verifyTurnstileToken,
};
