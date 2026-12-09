import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { describe, expect, it } from "vitest";

import { encodeEnvValue, parseEnvFile, serializeEnvFile } from "@/lib/env-file";

/** Deterministic generator, so a failure reproduces. */
function random(seed: number) {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  return {
    next,
    int: (maximum: number) => Math.floor(next() * maximum),
    pick: <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)],
  };
}

const VALUE_ALPHABET = [
  "a", "Z", "0", " ", "\t", "\n", "\r", "'", "\"", "`", "\\", "$", "{", "}", "(", ")", "#", "=", ":", "-",
  "é", "😀", "%", "@", "!", "*", "~", ";", "|", "&",
] as const;

// What a single written assignment may look like: unquoted safe text, a
// single-quoted value (may span lines), or a double-quoted value with only
// \n and \r escapes and no $, backtick, backslash, or quote inside.
const SHELL_SAFE_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_.-]*=(?:[A-Za-z0-9_@%+=:,./-]*|'[^']*'|"(?:[^"\\$`]|\\[nr])*")$/s;

describe(".env interoperability with dotenv", () => {
  it("writes 2,000 random values that dotenv reads back exactly", () => {
    const rng = random(42);
    let written = 0;
    for (let round = 0; round < 2000; round += 1) {
      let value = "";
      for (let index = rng.int(14); index > 0; index -= 1) value += rng.pick(VALUE_ALPHABET);
      const variables = [{ key: "BEFORE", value: "1" }, { key: "VALUE", value }, { key: "AFTER", value: "2" }];
      const { text, skipped } = serializeEnvFile(variables);
      if (skipped.length) {
        expect(skipped).toEqual(["VALUE"]);
        expect(text).toBe("BEFORE=1\nAFTER=2\n");
        continue;
      }
      written += 1;
      expect(dotenv.parse(text), JSON.stringify(value)).toEqual({ BEFORE: "1", VALUE: value, AFTER: "2" });
      const ours = parseEnvFile(text);
      expect(ours.ignored).toEqual([]);
      expect(ours.entries.map((entry) => entry.value)).toEqual(["1", value, "2"]);
      expect(`VALUE=${encodeEnvValue(value)}`).toMatch(SHELL_SAFE_ASSIGNMENT);
    }
    // Most random values, including every one without a quote-and-dollar mix, are written.
    expect(written).toBeGreaterThan(1200);
  });

  it("agrees with dotenv on random files it accepts", () => {
    const rng = random(7);
    const unquoted = ["abc", "a b", "x=y", "a'b", "a\"b", "http://h:1/p?q=1", "$HOME", "1.5", "é"];
    const quotedBody = ["abc", "a b", "#not a comment", "line1\nline2", "a\\nb", "$HOME", "é😀", " padded ", ""];
    let compared = 0;
    for (let round = 0; round < 1000; round += 1) {
      const lines: string[] = [];
      for (let index = 1 + rng.int(8); index > 0; index -= 1) {
        const kind = rng.int(8);
        if (kind === 0) { lines.push(""); continue; }
        if (kind === 1) { lines.push(`# ${rng.pick(unquoted)}`); continue; }
        const key = rng.pick(["A", "B", "C_1", "next.public", "DB-URL", "_X"]);
        const prefix = rng.int(4) === 0 ? "export " : "";
        const equals = rng.pick(["=", " = ", "= ", " ="]);
        const comment = rng.int(3) === 0 ? " # trailing comment" : "";
        let value: string;
        switch (kind) {
          case 2: value = rng.pick(unquoted); break;
          case 3: value = `'${rng.pick(quotedBody).replace(/'/g, "")}'`; break;
          case 4: value = `"${rng.pick(quotedBody)}"`; break;
          case 5: value = `\`${rng.pick(quotedBody)}\``; break;
          case 6: value = `"${rng.pick(quotedBody)}\\"${rng.pick(quotedBody)}"`; break;
          default: value = ""; break;
        }
        lines.push(`${prefix}${key}${equals}${value}${comment}`);
      }
      const text = lines.join(rng.pick(["\n", "\r\n"]));
      const ours = parseEnvFile(text);
      if (ours.ignored.length) continue;
      compared += 1;
      const expected = dotenv.parse(text);
      expect(Object.fromEntries(ours.entries.map((entry) => [entry.key, entry.value])), JSON.stringify(text)).toEqual(expected);
    }
    expect(compared).toBeGreaterThan(800);
  });

  it.runIf(existsSync("/bin/sh"))("never runs a command when a shell sources the copied file", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "keymint-env-"));
    try {
      const canary = path.join(directory, "ran");
      const payloads = [
        `$(touch ${canary})`, `\`touch ${canary}\``, `'; touch ${canary}; '`, `"; touch ${canary}; "`,
        `x\ntouch ${canary}`, `x\r\ntouch ${canary}`, `it's $(touch ${canary})`, `\\$(touch ${canary})`,
        `\${X:-$(touch ${canary})}`, `a"$(touch ${canary})"b`,
      ];
      const source = (text: string) => {
        const file = path.join(directory, "copied.env");
        writeFileSync(file, text);
        const result = spawnSync("/bin/sh", ["-c", `. "${file}"`], {
          cwd: directory, encoding: "utf8", env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
        });
        expect(result.error).toBeUndefined();
      };
      // Positive control: the harness does detect command substitution.
      source(`K="$(touch ${canary})"\n`);
      expect(existsSync(canary)).toBe(true);
      rmSync(canary);

      const { text } = serializeEnvFile(payloads.map((value, index) => ({ key: `K${index}`, value })));
      source(text);
      expect(existsSync(canary)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
