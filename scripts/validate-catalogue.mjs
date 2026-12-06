import fs from "node:fs";
import path from "node:path";

const PLUGIN_DIR = path.resolve(process.cwd(), "archive-project");
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const FOLDER_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Recursively collects all file paths under a directory.
 * @param {string} dirPath Directory to walk.
 * @returns {string[]} List of absolute file paths.
 */
function walkFiles(dirPath) {
  /** @type {string[]} */
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        throw new Error(`Disallowed node_modules directory found at ${fullPath}`);
      }
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Validates the BetterGravity archive-project plugin directory against pre-flight catalogue rules.
 * @returns {void}
 */
function main() {
  if (!fs.existsSync(PLUGIN_DIR)) {
    throw new Error(`Missing plugin directory: ${PLUGIN_DIR}`);
  }

  const folderId = path.basename(PLUGIN_DIR);
  if (!FOLDER_ID_RE.test(folderId)) {
    throw new Error(`Invalid plugin folder ID "${folderId}"`);
  }

  const manifestPath = path.join(PLUGIN_DIR, "plugin.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing plugin.json at ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const field of ["name", "description", "version", "author"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim().length === 0) {
      throw new Error(`plugin.json missing required string field "${field}"`);
    }
  }

  const files = walkFiles(PLUGIN_DIR);
  let totalBytes = 0;

  for (const filePath of files) {
    const buf = fs.readFileSync(filePath);
    totalBytes += buf.length;
    if (buf.includes(Buffer.from("\r\n"))) {
      throw new Error(`CRLF line endings detected in ${path.relative(process.cwd(), filePath)}`);
    }
  }

  if (totalBytes >= MAX_TOTAL_BYTES) {
    throw new Error(`Plugin folder size ${totalBytes} exceeds 4 MB limit`);
  }

  console.log(`Catalogue pre-flight passed (${files.length} files, ${totalBytes} bytes).`);
}

try {
  main();
} catch (error) {
  console.error(`Catalogue pre-flight failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
