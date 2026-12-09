"use client";

import { MAX_RECORD_PLAINTEXT_BYTES } from "@/lib/vault-crypto";

function formatKiB(bytes: number) {
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`;
}

/**
 * Shows how much of the 64 KiB encrypted record a project uses. A project is
 * one encrypted record, so everything in it shares this budget.
 */
export function SizeMeter({ bytes, label = "Encrypted record size" }: { bytes: number; label?: string }) {
  const ratio = bytes / MAX_RECORD_PLAINTEXT_BYTES;
  const level = ratio > 1 ? "over" : ratio >= 0.9 ? "high" : ratio >= 0.75 ? "warn" : "ok";
  return (
    <div className={`env-size-meter env-size-${level}`}>
      <div className="env-size-copy">
        <span>{label}</span>
        <span>
          {formatKiB(bytes)} of {formatKiB(MAX_RECORD_PLAINTEXT_BYTES)}
        </span>
      </div>
      <progress
        aria-label={label}
        max={MAX_RECORD_PLAINTEXT_BYTES}
        value={Math.min(bytes, MAX_RECORD_PLAINTEXT_BYTES)}
      />
      {level === "over" && (
        <p className="field-error" role="alert">
          Too large to save. Remove variables or move some to another project.
        </p>
      )}
    </div>
  );
}
