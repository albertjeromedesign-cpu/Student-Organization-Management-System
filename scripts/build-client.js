const fs = require("node:fs/promises");
const path = require("node:path");
const esbuild = require("esbuild");

const clientDirectory = path.resolve(__dirname, "..", "client");
const outputDirectory = path.resolve(__dirname, "..", "public", "js");

async function buildClientBundles() {
  const entries = await fs.readdir(clientDirectory, { withFileTypes: true });
  const entryPoints = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => path.join(clientDirectory, entry.name))
    .sort();

  if (entryPoints.length === 0) {
    return;
  }

  await esbuild.build({
    entryPoints,
    bundle: true,
    minify: true,
    format: "iife",
    outdir: outputDirectory,
    entryNames: "[name]",
  });
}

buildClientBundles().catch((error) => {
  console.error("[build:client] Failed to build client bundles:", error);
  process.exitCode = 1;
});
