import {
  ENV_KEY_PATTERN,
  MAX_ENV_VALUE_LENGTH,
  MAX_ENV_VARIABLES_PER_ENVIRONMENT,
} from "@/lib/vault-crypto";

/**
 * Browser-only `.env` parsing and serialization. The dialect follows Node
 * `dotenv` 17 (also used by Next.js): `export` prefixes, `#` comments, single,
 * double and backtick quotes, multi-line quoted values, and `\n` / `\r` escapes
 * in double quotes only. Variables are never expanded.
 *
 * Results never contain the raw text of a rejected line, because it may hold a
 * secret: rejected lines are reported by line number and reason only.
 */

export const MAX_ENV_INPUT_BYTES = 128 * 1024;

/**
 * Names a POSIX shell accepts in an assignment. Keymint stores keys with `.`
 * and `-` too, but `A.B=x` in a sourced file is run as a command, which would
 * print the value in an error message, so such keys are never written.
 */
export const SHELL_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type EnvIgnoredReason =
  | "invalid-key"
  | "expected-equals"
  | "trailing-text"
  | "unterminated-quote"
  | "control-character"
  | "value-too-long";

export type EnvWarningCode =
  | "suspicious-multiline"
  | "hash-truncated"
  | "escape-semantics-differ"
  | "dollar-expansion"
  | "invisible-characters";

export type EnvFileEntry = { key: string; value: string; line: number };

export type EnvParseResult = {
  entries: EnvFileEntry[];
  ignored: Array<{ line: number; reason: EnvIgnoredReason }>;
  duplicates: Array<{ key: string; lines: number[] }>;
  warnings: Array<{ line: number; key: string; code: EnvWarningCode }>;
  overflow: number;
};

const QUOTES = new Set(["\"", "'", "`"]);
const EXPORT_PREFIX = /^export[ \t]+/;
const KEY_TOKEN = /^[^\s=:]+/;
const AFTER_CLOSING_QUOTE = /^[ \t]*(?:#.*)?$/;
const ASSIGNMENT_LINE = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=/;
const FORBIDDEN_VALUE_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const INVISIBLE_CHARACTER = /[\u00a0\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const EXPANSION = /\$[A-Za-z_{]/;

/**
 * Parses `.env` text. Duplicate keys keep their first position and their last
 * value, as `dotenv` does. Lines `dotenv` would read into a broken value (an
 * unterminated quote, text after a closing quote, `KEY: value`) are reported
 * instead of being imported.
 */
export function parseEnvFile(input: string): EnvParseResult {
  if (input.length > MAX_ENV_INPUT_BYTES) throw new RangeError("The .env text is too large");
  const lines = input.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n");
  const result: EnvParseResult = { entries: [], ignored: [], duplicates: [], warnings: [], overflow: 0 };
  const indexByKey = new Map<string, number>();
  const linesByKey = new Map<string, number[]>();
  // Once a scan for a quote character reaches the end of the input, every scan
  // for that character starting later fails too; remembering it keeps parsing linear.
  const unterminatedFrom = new Map<string, number>();

  let index = 0;
  while (index < lines.length) {
    const lineNumber = index + 1;
    const line = lines[index];
    index += 1;
    const start = line.replace(/^[ \t]+/, "");
    if (start === "" || start.startsWith("#")) continue;

    const rest = start.replace(EXPORT_PREFIX, "");
    const key = KEY_TOKEN.exec(rest)?.[0];
    if (!key || !ENV_KEY_PATTERN.test(key)) {
      result.ignored.push({ line: lineNumber, reason: "invalid-key" });
      continue;
    }
    const afterKey = rest.slice(key.length).replace(/^[ \t]+/, "");
    if (afterKey[0] !== "=") {
      result.ignored.push({ line: lineNumber, reason: "expected-equals" });
      continue;
    }
    const afterEquals = afterKey.slice(1);
    const valueText = afterEquals.replace(/^[ \t]+/, "");
    const warnings: EnvWarningCode[] = [];
    let value: string;

    if (QUOTES.has(valueText[0])) {
      const quote = valueText[0];
      const scanned = scanQuoted(lines, index - 1, line.length - valueText.length + 1, quote, unterminatedFrom);
      if (!scanned) {
        result.ignored.push({ line: lineNumber, reason: "unterminated-quote" });
        continue;
      }
      index = scanned.endLine + 1;
      if (!AFTER_CLOSING_QUOTE.test(scanned.trailing)) {
        result.ignored.push({ line: lineNumber, reason: "trailing-text" });
        continue;
      }
      const raw = scanned.raw;
      if (raw.includes("\n") && raw.split("\n").slice(1).some((part) => ASSIGNMENT_LINE.test(part))) {
        warnings.push("suspicious-multiline");
      }
      if (quote === "\"") {
        if (raw.includes("\\\\") || raw.includes("\\\"") || raw.includes("\\t")) warnings.push("escape-semantics-differ");
        value = raw.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
      } else {
        if (quote === "'" && (raw.includes("\\\\") || raw.includes("\\'"))) warnings.push("escape-semantics-differ");
        value = raw;
      }
    } else {
      const hash = afterEquals.indexOf("#");
      if (hash >= 0 && (hash === 0 || !/[ \t]/.test(afterEquals[hash - 1]))) warnings.push("hash-truncated");
      value = (hash >= 0 ? afterEquals.slice(0, hash) : afterEquals).trim();
    }

    if (FORBIDDEN_VALUE_CHARACTER.test(value)) {
      result.ignored.push({ line: lineNumber, reason: "control-character" });
      continue;
    }
    if (value.length > MAX_ENV_VALUE_LENGTH) {
      result.ignored.push({ line: lineNumber, reason: "value-too-long" });
      continue;
    }
    if (EXPANSION.test(value)) warnings.push("dollar-expansion");
    if (INVISIBLE_CHARACTER.test(value)) warnings.push("invisible-characters");

    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      result.entries[existing] = { key, value, line: lineNumber };
      linesByKey.get(key)?.push(lineNumber);
    } else if (result.entries.length >= MAX_ENV_VARIABLES_PER_ENVIRONMENT) {
      result.overflow += 1;
      continue;
    } else {
      indexByKey.set(key, result.entries.length);
      linesByKey.set(key, [lineNumber]);
      result.entries.push({ key, value, line: lineNumber });
    }
    for (const code of warnings) result.warnings.push({ line: lineNumber, key, code });
  }

  for (const [key, keyLines] of linesByKey) {
    if (keyLines.length > 1) result.duplicates.push({ key, lines: keyLines });
  }
  // Keep only warnings about the occurrence that was actually imported.
  const importedLines = new Set(result.entries.map((entry) => entry.line));
  result.warnings = result.warnings.filter((warning) => importedLines.has(warning.line));
  return result;
}

/**
 * Finds the closing quote, which may be on a later line. A backslash followed
 * by the quote character does not close the value, matching `dotenv`.
 */
function scanQuoted(
  lines: string[],
  startLine: number,
  startColumn: number,
  quote: string,
  unterminatedFrom: Map<string, number>,
): { raw: string; trailing: string; endLine: number } | null {
  const knownUnterminated = unterminatedFrom.get(quote);
  if (knownUnterminated !== undefined && startLine >= knownUnterminated) return null;
  const parts: string[] = [];
  let lineIndex = startLine;
  let column = startColumn;
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    let cursor = column;
    while (cursor < line.length) {
      const character = line[cursor];
      if (character === "\\" && line[cursor + 1] === quote) {
        cursor += 2;
      } else if (character === quote) {
        parts.push(line.slice(column, cursor));
        return { raw: parts.join("\n"), trailing: line.slice(cursor + 1), endLine: lineIndex };
      } else {
        cursor += 1;
      }
    }
    parts.push(line.slice(column));
    lineIndex += 1;
    column = 0;
  }
  unterminatedFrom.set(quote, startLine);
  return null;
}

const UNQUOTED_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
// Inside single quotes a backslash before the closing quote, or a doubled
// backslash, is read differently by dotenv and python-dotenv.
const SINGLE_QUOTE_UNSAFE = (value: string) =>
  value.includes("'") || value.includes("\r") || value.includes("\\\\") || value.endsWith("\\");

export type EnvSerializeResult = {
  text: string;
  /** Keys whose values cannot be written safely and must be copied individually. */
  skipped: string[];
  /** Keys whose values contain `$NAME`, which Next.js and Vite expand. */
  expandable: string[];
};

/**
 * Serializes variables to `.env` text that `dotenv` reads back exactly. The
 * output never uses backticks and never places `$`, a backtick, or a backslash
 * inside double quotes, because sourcing the file in a shell would run command
 * substitution. No comments are written, so no user text can add a line.
 */
export function serializeEnvFile(variables: ReadonlyArray<{ key: string; value: string }>): EnvSerializeResult {
  const lines: string[] = [];
  const skipped: string[] = [];
  const expandable: string[] = [];
  for (const { key, value } of variables) {
    const encoded = SHELL_ENV_KEY_PATTERN.test(key) && ENV_KEY_PATTERN.test(key) && !FORBIDDEN_VALUE_CHARACTER.test(value)
      ? encodeEnvValue(value)
      : null;
    if (encoded === null) {
      skipped.push(key);
      continue;
    }
    if (EXPANSION.test(value)) expandable.push(key);
    lines.push(`${key}=${encoded}`);
  }
  return { text: lines.length ? `${lines.join("\n")}\n` : "", skipped, expandable };
}

/** Returns the first safe encoding of `value`, or null when none round-trips. */
export function encodeEnvValue(value: string): string | null {
  if (value === "") return "";
  if (UNQUOTED_SAFE.test(value)) return value;
  const multiline = value.includes("\n") || value.includes("\r");
  if (!multiline && !SINGLE_QUOTE_UNSAFE(value)) return `'${value}'`;
  if (!/["\\$`]/.test(value)) return `"${value.replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
  if (!SINGLE_QUOTE_UNSAFE(value)) return `'${value}'`;
  return null;
}
