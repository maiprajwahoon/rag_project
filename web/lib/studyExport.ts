import type { Citation, StudyAnswerResponse } from "./types";

function buildCitationIndex(citations: Citation[]): Map<string, number> {
  const index = new Map<string, number>();
  citations.forEach((cit, idx) => {
    if (!index.has(cit.chunk_id)) {
      index.set(cit.chunk_id, idx + 1);
    }
  });
  return index;
}

function formatRefs(pointCitations: Citation[], refMap: Map<string, number>): string {
  const nums = Array.from(
    new Set(
      pointCitations
        .map((c) => refMap.get(c.chunk_id))
        .filter((n): n is number => n !== undefined)
    )
  );
  if (nums.length === 0) return "";
  return ` ${nums.map((n) => `[${n}]`).join("")}`;
}

export function formatStudyAnswerMarkdown(answer: StudyAnswerResponse): string {
  const lines: string[] = [];
  lines.push(`# ${answer.question} (${answer.marks} marks)`);
  lines.push("");

  if (answer.status === "not_covered") {
    lines.push(`> **Not covered in your notes:** ${answer.explanation}`);
    return lines.join("\n");
  }

  const refMap = buildCitationIndex(answer.citations);

  if (answer.definition.trim()) {
    lines.push(`**Definition:** ${answer.definition.trim()}`);
    lines.push("");
  }

  if (answer.intro.trim()) {
    lines.push(answer.intro.trim());
    lines.push("");
  }

  for (const section of answer.sections) {
    if (section.heading.trim()) {
      lines.push(`## ${section.heading.trim()}`);
      lines.push("");
    }
    for (const point of section.points) {
      const refs = formatRefs(point.citations, refMap);
      lines.push(`- ${point.text.trim()}${refs}`);
    }
    lines.push("");
  }

  if (answer.example && answer.example.text.trim()) {
    const refs = formatRefs(answer.example.citations, refMap);
    lines.push(`**Example:** ${answer.example.text.trim()}${refs}`);
    lines.push("");
  }

  if (answer.conclusion.trim()) {
    lines.push(`**Conclusion:** ${answer.conclusion.trim()}`);
    lines.push("");
  }

  if (answer.citations.length > 0) {
    lines.push("## Citations");
    lines.push("");
    answer.citations.forEach((cit, idx) => {
      const heading = cit.heading_path ? ` (${cit.heading_path})` : "";
      const snippet = cit.text.replace(/\s+/g, " ").trim();
      lines.push(`[${idx + 1}] **${cit.source_path}**${heading}: ${snippet}`);
    });
  }

  return lines.join("\n").trimEnd();
}

export function formatBankAnswersMarkdown(answers: StudyAnswerResponse[]): string {
  return answers
    .map((ans) => formatStudyAnswerMarkdown(ans))
    .join("\n\n---\n\n");
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
