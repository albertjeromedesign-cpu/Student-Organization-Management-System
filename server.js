const { loadConfig, ConfigError } = require("./config/env");

// Startup policy: DEGRADED MODE.
// Configuration problems stop the app immediately. A database that is down does
// not: the public landing page needs no data, so the server still starts and
// the health endpoints report the real database status.
async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\n[startup] ${error.message}\n`);
      console.error(
        "[startup] Copy .env.example to .env and fill in your local MySQL settings.\n",
      );
      process.exit(1);
    }
    throw error;
  }

  if (!config.googleOAuth.enabled) {
    console.warn(
      `[startup] Google sign-in is disabled; missing configuration: ${config.googleOAuth.missingSettings.join(", ")}.`,
    );
  }

  // Required only after validation so missing settings produce a clear message.
  const app = require("./app");
  const { checkConnection, closePool } = require("./config/database");
  const { closeSessionStore } = require("./config/session");

  const database = await checkConnection();
  if (database.connected) {
    console.log(
      `[startup] MySQL connected (database "${config.db.database}").`,
    );
  } else {
    console.warn(
      `[startup] MySQL is unavailable (${database.errorCode}). Starting in degraded mode.`,
    );
    console.warn(
      "[startup] Check that MySQL is running and the DB_* values in .env are correct.",
    );
  }

  if (database.connected && !config.isProduction) {
    const { ensureDevelopmentBootstrap } = require("./database/seed");
    try {
      await ensureDevelopmentBootstrap(config);
      console.log("[startup] Development bootstrap completed.");
    } catch (error) {
      console.warn(
        "[startup] Development bootstrap failed; continuing in degraded mode.",
        error.message,
      );
    }
  }

  const server = app.listen(config.port, () => {
    console.log(`[startup] CSPC ORBIT is running in ${config.nodeEnv} mode.`);
    if (config.nodeEnv === "production") {
      console.log("[startup] Public URL: https://csporbit.site");
    } else {
      console.log(`[startup] Local URL: http://localhost:${config.port}`);
    }
  });

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `[startup] Port ${config.port} is already in use. Change PORT in .env or stop the other process.`,
      );
    } else {
      console.error("[startup] Server error:", error);
    }
    process.exit(1);
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[shutdown] ${signal} received. Closing server...`);

    const forceExit = setTimeout(() => {
      console.error("[shutdown] Timed out. Forcing exit.");
      process.exit(1);
    }, 10000);
    forceExit.unref();

    server.close(async () => {
      try {
        await closeSessionStore();
        await closePool();
        console.log(
          "[shutdown] Session store and database pool closed. Goodbye.",
        );
        process.exit(0);
      } catch (error) {
        console.error("[shutdown] Error closing resources:", error.message);
        process.exit(1);
      }
    });
  }

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});

main().catch((error) => {
  console.error("[startup] Failed to start:", error);
  process.exit(1);
});
