import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { pdfjs } from "react-pdf";

import "@/components/PdfSourceViewer";

const require = createRequire(import.meta.url);

describe("PDF.js worker alignment", () => {
  it("configures workerSrc with the installed pdfjs version and matches pdfjs-dist bytes", () => {
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe(
      `/pdf.worker.min.mjs?v=${pdfjs.version}`
    );

    const pdfjsPkgPath = require.resolve("pdfjs-dist/package.json");
    const pdfjsPkg = JSON.parse(readFileSync(pdfjsPkgPath, "utf8")) as { version: string };
    expect(pdfjs.version).toBe(pdfjsPkg.version);

    const srcWorker = resolve(dirname(pdfjsPkgPath), "build", "pdf.worker.min.mjs");
    const publicWorker = resolve(process.cwd(), "public", "pdf.worker.min.mjs");
    expect(existsSync(srcWorker)).toBe(true);
    expect(existsSync(publicWorker)).toBe(true);

    const srcHash = createHash("sha256").update(readFileSync(srcWorker)).digest("hex");
    const pubHash = createHash("sha256").update(readFileSync(publicWorker)).digest("hex");
    expect(pubHash).toBe(srcHash);
  });
});
