import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(__dirname, "..");

const pdfjsPkgPath = require.resolve("pdfjs-dist/package.json");
const pdfjsPkg = JSON.parse(readFileSync(pdfjsPkgPath, "utf8"));
const srcWorker = resolve(dirname(pdfjsPkgPath), "build", "pdf.worker.min.mjs");
const publicDir = join(webRoot, "public");
const destWorker = join(publicDir, "pdf.worker.min.mjs");

if (!existsSync(srcWorker)) {
  throw new Error(`Expected pdfjs worker not found at ${srcWorker}`);
}

mkdirSync(publicDir, { recursive: true });

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
if (!existsSync(destWorker) || sha256(srcWorker) !== sha256(destWorker)) {
  copyFileSync(srcWorker, destWorker);
  console.log(`Synced pdf.worker.min.mjs for pdfjs-dist@${pdfjsPkg.version}`);
}
