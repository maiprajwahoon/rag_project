const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "were",
  "what",
  "when",
  "which",
  "with",
]);

export interface NormalizedTextMap {
  normalized: string;
  /** Inclusive original character offset for each index in `normalized`. */
  startMap: number[];
  /** Exclusive original character offset for each index in `normalized`. */
  endMap: number[];
}

export interface TextMatchRange {
  start: number;
  end: number;
  sentence: string;
}

export interface HighlightPickResult {
  sentences: string[];
  confident: boolean;
}

function normalizeChar(ch: string): string {
  if (ch === "\u2018" || ch === "\u2019" || ch === "\u201A") return "'";
  if (ch === "\u201C" || ch === "\u201D" || ch === "\u201E") return '"';
  if (ch === "\u2010" || ch === "\u2011" || ch === "\u2012" || ch === "\u2013" || ch === "\u2014" || ch === "\u2212") {
    return "-";
  }
  return ch;
}

/**
 * Normalize text across line breaks, whitespace runs, curly quotes, and dashes
 * while preserving exact original character offsets for DOM span highlighting.
 */
export function normalizeWithMap(raw: string): NormalizedTextMap {
  const chars: string[] = [];
  const startMap: number[] = [];
  const endMap: number[] = [];
  let inSpace = true; // trim leading whitespace

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    // Strip soft hyphens inserted by PDF hyphenation
    if (ch === "\u00AD") {
      i += 1;
      continue;
    }

    // Join word-\nwrap splits cleanly across line breaks
    if (
      (ch === "-" || ch === "\u2010") &&
      i + 1 < raw.length &&
      /\r|\n/.test(raw[i + 1])
    ) {
      let j = i + 1;
      while (j < raw.length && /[\r\n\t ]/.test(raw[j])) {
        j += 1;
      }
      chars.push("-");
      startMap.push(i);
      endMap.push(j);
      inSpace = false;
      i = j;
      continue;
    }

    if (/\s|\u00A0/.test(ch)) {
      if (!inSpace && chars.length > 0) {
        let j = i + 1;
        while (j < raw.length && /\s|\u00A0/.test(raw[j])) {
          j += 1;
        }
        if (j < raw.length) {
          chars.push(" ");
          startMap.push(i);
          endMap.push(j);
        }
        inSpace = true;
        i = j;
        continue;
      }
      i += 1;
      continue;
    }

    inSpace = false;
    chars.push(normalizeChar(ch));
    startMap.push(i);
    endMap.push(i + 1);
    i += 1;
  }

  return {
    normalized: chars.join(""),
    startMap,
    endMap,
  };
}

/** Normalize a search query cleanly to align with `normalizeWithMap(raw).normalized`. */
export function normalizeForSearch(text: string): string {
  return normalizeWithMap(text).normalized.toLowerCase();
}

/** Find a target sentence inside raw PDF/page text tolerating wraps, spaces, hyphens, and quotes. */
export function findNormalizedMatch(rawPageText: string, needleSentence: string): TextMatchRange | null {
  const cleanNeedle = normalizeForSearch(needleSentence).trim();
  if (cleanNeedle.length < 6) return null;

  const { normalized, startMap, endMap } = normalizeWithMap(rawPageText);
  const haystack = normalized.toLowerCase();

  let pos = haystack.indexOf(cleanNeedle);
  let matchedLen = cleanNeedle.length;

  // Also try hyphen-insensitive lookup (e.g. "held-out" vs "held out")
  if (pos === -1) {
    const foldHyphens = (s: string) => s.replace(/[-]+/g, " ").replace(/\s+/g, " ").trim();
    const foldedHaystack = foldHyphens(haystack);
    const foldedNeedle = foldHyphens(cleanNeedle);
    if (foldedNeedle.length >= 6) {
      const fPos = foldedHaystack.indexOf(foldedNeedle);
      if (fPos !== -1) {
        // Re-map approximate anchor using leading/trailing content tokens in normalized haystack
        const words = cleanNeedle.split(/[^a-z0-9.]+/).filter((w) => w.length >= 2);
        if (words.length >= 2) {
          const firstIdx = haystack.indexOf(words[0]);
          const lastWord = words[words.length - 1];
          const lastIdx = firstIdx !== -1 ? haystack.indexOf(lastWord, firstIdx) : -1;
          if (firstIdx !== -1 && lastIdx !== -1 && lastIdx - firstIdx <= cleanNeedle.length * 1.5) {
            pos = firstIdx;
            matchedLen = lastIdx + lastWord.length - firstIdx;
          }
        }
      }
    }
  }

  if (pos === -1 || pos >= startMap.length) {
    return null;
  }
  const endIdx = Math.min(pos + matchedLen - 1, endMap.length - 1);
  return {
    start: startMap[pos],
    end: endMap[endIdx],
    sentence: needleSentence,
  };
}

function cleanMarkdownAndCitations(text: string): string {
  return text
    .replace(/\[([^\[\]]+)\]/g, " ")
    .replace(/[*_`>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitChunkStatements(chunkText: string): string[] {
  const withoutHeadings = chunkText.replace(/^#{1,6}\s+Page\s+\d+.*$/gim, "");
  const rawLines = withoutHeadings
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^[•●▪\-*]+$/.test(l));

  const statements: string[] = [];
  for (const line of rawLines) {
    const cleanLine = line.replace(/^[•●▪\-*]\s+/, "").trim();
    if (!cleanLine) continue;
    const parts = cleanLine.split(/(?<=[.!?])\s+(?=[A-Z0-9("'`])/);
    for (const part of parts) {
      const s = part.trim();
      if (s.length >= 10) {
        statements.push(s);
      }
    }
  }
  return statements;
}

function tokenizeTerms(text: string): { words: Set<string>; numbers: Set<string> } {
  const norm = normalizeForSearch(text);
  const rawWords = norm.match(/[a-z0-9][a-z0-9._-]*/g) ?? [];
  const words = new Set<string>();
  const numbers = new Set<string>();
  for (const w of rawWords) {
    const clean = w.replace(/[.,;:!?)]+$/, "");
    if (!clean) continue;
    if (/^\d/.test(clean)) {
      numbers.add(clean);
      words.add(clean);
    } else if (clean.length >= 3 && !STOPWORDS.has(clean)) {
      words.add(clean);
    }
  }
  return { words, numbers };
}

function scorePair(chunkStatement: string, answerStatement: string): number {
  const cTokens = tokenizeTerms(chunkStatement);
  const aTokens = tokenizeTerms(answerStatement);
  if (cTokens.words.size === 0 || aTokens.words.size === 0) return 0;

  let overlap = 0;
  for (const t of cTokens.words) {
    if (aTokens.words.has(t)) overlap += 1;
  }
  if (overlap === 0) return 0;

  const precision = overlap / cTokens.words.size;
  const recall = overlap / aTokens.words.size;
  let score = 0.55 * recall + 0.45 * precision;

  if (aTokens.numbers.size > 0 && cTokens.numbers.size > 0) {
    let numMatches = 0;
    for (const n of aTokens.numbers) {
      if (cTokens.numbers.has(n)) numMatches += 1;
    }
    if (numMatches > 0) {
      score += 0.25 * (numMatches / aTokens.numbers.size);
    } else {
      score *= 0.45; // Numeric mismatch between answer and chunk line
    }
  }

  return Math.min(score, 1.0);
}

/**
 * Pick only the specific sentence(s) inside `chunkText` that directly support `answerText`.
 * Returns `confident: false` when no sentence meets the similarity threshold.
 */
export function pickHighlightSentences(
  chunkText: string,
  answerText?: string | null,
  citedChunkId?: string | null,
  citationNumber?: number | null
): HighlightPickResult {
  const statements = splitChunkStatements(chunkText);
  if (statements.length === 0) {
    return { sentences: [], confident: false };
  }

  const rawAnswer = answerText?.trim() ?? "";
  if (!rawAnswer) {
    if (statements.length === 1 && statements[0].length <= 260) {
      return { sentences: [statements[0]], confident: true };
    }
    return { sentences: [], confident: false };
  }

  // Split answer into sentences and prioritize sentences explicitly citing this chunk/number.
  const rawAnswerLines = rawAnswer
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const targetedAnswerSentences = rawAnswerLines.filter((line) => {
    if (citedChunkId && line.includes(citedChunkId)) return true;
    if (typeof citationNumber === "number") {
      const m = line.match(new RegExp(`\\[(?:[^\\]]*,\\s*)?${citationNumber}(?:\\s*,[^\\]]*)?\\]`));
      if (m) return true;
    }
    return false;
  });

  const targetList = (
    targetedAnswerSentences.length > 0 ? targetedAnswerSentences : rawAnswerLines
  )
    .map(cleanMarkdownAndCitations)
    .filter((s) => s.length >= 6);

  if (targetList.length === 0) {
    return { sentences: [], confident: false };
  }

  const scored = statements.map((stmt) => {
    let best = 0;
    for (const ansStmt of targetList) {
      const s = scorePair(stmt, ansStmt);
      if (s > best) best = s;
    }
    return { stmt, score: best };
  });

  const bestScore = Math.max(...scored.map((x) => x.score), 0);
  if (bestScore < 0.36) {
    return { sentences: [], confident: false };
  }

  const threshold = Math.max(0.36, bestScore * 0.68);
  const picked = scored
    .filter((x) => x.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.stmt);

  return {
    sentences: picked,
    confident: picked.length > 0,
  };
}
