/**
 * Helpers for formatting citation labels without duplicating "Page N"
 * when a document chunk's heading path is itself "Page N".
 */

/**
 * Remove redundant "Page N" segments from a heading path when a page number
 * is already displayed alongside it.
 */
export function getCleanHeadingPath(
  headingPath: string | null | undefined,
  pageNumber: number | null | undefined
): string | null {
  if (!headingPath) return null;
  const rawSegments = headingPath
    .split(">")
    .map((seg) => seg.trim())
    .filter(Boolean);

  if (rawSegments.length === 0) return null;

  const filtered =
    typeof pageNumber === "number"
      ? rawSegments.filter((seg) => !/^page\s+\d+$/i.test(seg))
      : rawSegments;

  return filtered.length > 0 ? filtered.join(" > ") : null;
}

/**
 * Format a compact citation chip label:
 * `[1] report.pdf · Page 2` (or `[1] guide.md · page unavailable · Section`)
 * without repeating `Page 2 · Page 2`.
 */
export function formatCitationChipLabel(
  indexOneBased: number,
  sourcePath: string,
  pageNumber: number | null | undefined,
  headingPath: string | null | undefined
): string {
  const pagePart =
    typeof pageNumber === "number" ? `Page ${pageNumber}` : "page unavailable";
  const cleanHeading = getCleanHeadingPath(headingPath, pageNumber);

  const parts = [`[${indexOneBased}] ${sourcePath}`, pagePart];
  if (cleanHeading) {
    parts.push(cleanHeading);
  }
  return parts.join(" · ");
}
