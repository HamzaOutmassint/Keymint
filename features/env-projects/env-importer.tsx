"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Cancel01Icon, FileUploadIcon, ViewIcon, ViewOffSlashIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/icons";
import { Alert, Button, IconButton, Modal } from "@/components/ui";
import { useVaultMutations } from "@/features/vault/data";
import { logClientActivity } from "@/features/activity/log-client";
import {
  MAX_ENV_INPUT_BYTES,
  parseEnvFile,
  type EnvIgnoredReason,
  type EnvParseResult,
  type EnvWarningCode,
} from "@/lib/env-file";
import {
  applyEnvImport,
  measureEnvProjectRecordBytes,
  planEnvImport,
  suggestSecret,
  type EnvImportStrategy,
} from "@/lib/env-projects";
import {
  ENV_KEY_PATTERN,
  MAX_ENV_VARIABLES_PER_ENVIRONMENT,
  MAX_RECORD_PLAINTEXT_BYTES,
  type EnvEnvironmentV1,
  type EnvProjectValueV1,
  type EnvVariableV1,
} from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";
import { MASKED_VALUE, SENSITIVE_INPUT_PROPS } from "./sensitive-input";
import { SizeMeter } from "./size-meter";
import { useRevealedValues } from "./use-revealed-values";

type Draft = { id: string; key: string; value: string; secret: boolean };
type Report = Omit<EnvParseResult, "entries">;

const IGNORED_REASONS: Record<EnvIgnoredReason, string> = {
  "invalid-key": "not a valid variable name",
  "expected-equals": "no = sign after the name",
  "trailing-text": "text after the closing quote",
  "unterminated-quote": "the quote is never closed",
  "control-character": "contains a control character",
  "value-too-long": "the value is too long",
};

const WARNINGS: Record<EnvWarningCode, string> = {
  "suspicious-multiline": "A quoted value spans several lines that look like variables. A closing quote may be missing.",
  "hash-truncated": "The value was cut at #. Quote the value if # belongs to it.",
  "escape-semantics-differ": "Backslash escapes are read differently by other tools, such as Python or Docker Compose.",
  "dollar-expansion": "Contains $NAME, which Next.js and Vite expand.",
  "invisible-characters": "Contains invisible or non-breaking space characters.",
};

const STRATEGIES: Record<EnvImportStrategy, string> = {
  add: "Add new variables, keep existing values",
  overwrite: "Add new variables, update existing values",
  replace: "Replace the whole environment",
};

const FORBIDDEN_VALUE_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

function projectValue(project: EnvProject): EnvProjectValueV1 {
  return { environments: project.environments, favorite: project.favorite, name: project.name, notes: project.notes };
}

/** Decodes a file as strict UTF-8, so a damaged file is rejected instead of silently altering a secret. */
async function readUtf8(file: File): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
}

/**
 * Imports a `.env` file or pasted text into one environment. Everything is
 * parsed on this device; only the re-encrypted project is uploaded. Values in
 * the preview stay masked unless revealed one at a time.
 */
export function EnvImporter({
  project,
  environment,
  onClose,
}: {
  project: EnvProject;
  environment: EnvEnvironmentV1;
  onClose: () => void;
}) {
  const id = useId();
  const mutations = useVaultMutations();
  const fileInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [strategy, setStrategy] = useState<EnvImportStrategy>("add");
  // The exact removal list the user ticked; a different list needs a new tick.
  const [confirmedRemoval, setConfirmedRemoval] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const { isRevealed, reveal, hide } = useRevealedValues("env-import");

  // A file dropped outside the drop zone must not open in the tab.
  useEffect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  function detect(source: string) {
    if (new TextEncoder().encode(source).byteLength > MAX_ENV_INPUT_BYTES) {
      toast.error("That text is larger than 128 KiB");
      return;
    }
    const { entries, ...rest } = parseEnvFile(source);
    const existing = new Map(environment.variables.map((item) => [item.key, item]));
    setDrafts(entries.map((entry) => ({
      id: crypto.randomUUID(),
      key: entry.key,
      value: entry.value,
      secret: existing.get(entry.key)?.secret ?? suggestSecret(entry.key),
    })));
    setReport(rest);
    // Pasted secrets should not linger in the text area.
    setText("");
    if (!entries.length) toast.error("No variables were detected");
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > MAX_ENV_INPUT_BYTES) {
        toast.error("That file is larger than 128 KiB");
        return;
      }
      detect(await readUtf8(file));
    } catch {
      toast.error("The file could not be read as UTF-8 text");
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  const variables: EnvVariableV1[] = useMemo(
    () => (drafts ?? []).map((item) => ({ key: item.key, secret: item.secret, value: item.value })),
    [drafts],
  );
  const keyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of variables) counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
    return counts;
  }, [variables]);
  const invalidKeys = variables.some((item) => !ENV_KEY_PATTERN.test(item.key) || (keyCounts.get(item.key) ?? 0) > 1);
  const invalidValues = variables.some((item) => FORBIDDEN_VALUE_CHARACTER.test(item.value));
  const plan = useMemo(
    () => (invalidKeys ? null : planEnvImport(environment.variables, variables, strategy)),
    [environment.variables, variables, strategy, invalidKeys],
  );
  const size = useMemo(() => {
    if (!plan || plan.variables.length > MAX_ENV_VARIABLES_PER_ENVIRONMENT) return null;
    return measureEnvProjectRecordBytes(applyEnvImport(projectValue(project), environment.id, variables, strategy, plan.removed));
  }, [plan, project, environment.id, variables, strategy]);
  const tooMany = Boolean(plan && plan.variables.length > MAX_ENV_VARIABLES_PER_ENVIRONMENT);
  const removalSignature = plan?.removed.join("\n") ?? "";
  const confirmRemoval = confirmedRemoval === removalSignature;
  const needsRemovalConfirmation = Boolean(plan?.removed.length) && !confirmRemoval;
  const canApply = Boolean(drafts?.length) && !invalidKeys && !invalidValues && !tooMany &&
    size !== null && size <= MAX_RECORD_PLAINTEXT_BYTES && !needsRemovalConfirmation;

  async function apply() {
    if (!canApply || busy) return;
    setBusy(true);
    try {
      await mutations.updateEnvProject(
        project.id,
        (current) => applyEnvImport(current, environment.id, variables, strategy, plan?.removed ?? []),
        { log: false },
      );
      await logClientActivity("ENV_FILE_IMPORTED");
      toast.success(`Imported into ${environment.name}`);
      setDrafts(null);
      onClose();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function updateDraft(draftId: string, change: Partial<Draft>) {
    setDrafts((current) => current?.map((item) => (item.id === draftId ? { ...item, ...change } : item)) ?? null);
  }

  const warningsByCode = new Map<EnvWarningCode, string[]>();
  for (const warning of report?.warnings ?? []) {
    warningsByCode.set(warning.code, [...(warningsByCode.get(warning.code) ?? []), warning.key]);
  }

  return (
    <Modal
      open
      large
      onClose={onClose}
      title={`Import into ${environment.name}`}
      description="The file is read on this device only. Values are encrypted before anything is uploaded."
      loading={busy}
      loadingLabel="Encrypting imported variables"
      footer={
        drafts === null ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!text.trim()} onClick={() => detect(text)}>
              Detect variables
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => { setDrafts(null); setReport(null); }}>Back</Button>
            <Button variant="primary" disabled={!canApply} onClick={() => void apply()} loading={busy}>
              Import {variables.length} {variables.length === 1 ? "variable" : "variables"}
            </Button>
          </>
        )
      }
    >
      {drafts === null ? (
        <div className="recovery-importer">
          <div
            className={`recovery-dropzone ${dragging ? "recovery-dropzone-active" : ""}`.trim()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void readFile(event.dataTransfer.files[0]);
            }}
          >
            <Icon icon={FileUploadIcon} size={22} />
            <span>Drop a .env file here, or</span>
            <Button type="button" onClick={() => fileInput.current?.click()}>
              Choose file
            </Button>
            {/* No accept filter: it would hide files such as .env.local or .env.production. */}
            <input
              ref={fileInput}
              type="file"
              hidden
              aria-label=".env file"
              onChange={(event) => void readFile(event.target.files?.[0])}
            />
          </div>
          <label className="field-label" htmlFor={`${id}-paste`}>
            Or paste the variables
          </label>
          <textarea
            id={`${id}-paste`}
            className="textarea recovery-paste env-mono"
            placeholder={"DATABASE_URL=postgresql://…\nAPI_KEY=…"}
            value={text}
            onChange={(event) => setText(event.target.value)}
            {...SENSITIVE_INPUT_PROPS}
          />
          <p className="recovery-hint">
            Supports <code>export</code>, comments, quotes, and multi-line values. Variables are not expanded.
          </p>
        </div>
      ) : (
        <div className="stack">
          <p className="recovery-summary" role="status">
            Detected {drafts.length} {drafts.length === 1 ? "variable" : "variables"}
            {report && report.ignored.length > 0 && ` · ${report.ignored.length} ${report.ignored.length === 1 ? "line" : "lines"} ignored`}
          </p>
          {report && report.overflow > 0 && (
            <Alert variant="danger">
              {report.overflow} more {report.overflow === 1 ? "variable was" : "variables were"} left out: an environment can hold up to {MAX_ENV_VARIABLES_PER_ENVIRONMENT}.
            </Alert>
          )}
          {report && report.ignored.length > 0 && (
            <details className="recovery-ignored" open>
              <summary>Ignored lines</summary>
              <ul>
                {report.ignored.map((item) => (
                  <li key={item.line}>
                    <span>Line {item.line}: {IGNORED_REASONS[item.reason]}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {report && report.duplicates.length > 0 && (
            <Alert>
              Defined more than once, so the last value is used:{" "}
              {report.duplicates.map((item) => `${item.key} (lines ${item.lines.join(", ")})`).join("; ")}
            </Alert>
          )}
          {[...warningsByCode].map(([code, keys]) => (
            <Alert key={code}>
              {WARNINGS[code]} {keys.join(", ")}
            </Alert>
          ))}
          {drafts.length > 0 && (
            <ul className="env-draft-list" aria-label="Detected variables">
              {drafts.map((item, index) => {
                const revealed = isRevealed(item.id);
                const keyInvalid = !ENV_KEY_PATTERN.test(item.key) || (keyCounts.get(item.key) ?? 0) > 1;
                return (
                  <li key={item.id} className="env-draft-row">
                    <input
                      className={`input env-mono ${keyInvalid ? "input-invalid" : ""}`.trim()}
                      aria-label={`Variable ${index + 1} name`}
                      aria-invalid={keyInvalid}
                      maxLength={256}
                      value={item.key}
                      onChange={(event) => updateDraft(item.id, { key: event.target.value })}
                      {...SENSITIVE_INPUT_PROPS}
                    />
                    {revealed || !item.secret ? (
                      <textarea
                        className="textarea env-mono env-draft-value"
                        aria-label={`Variable ${index + 1} value`}
                        rows={1}
                        value={item.value}
                        onChange={(event) => updateDraft(item.id, { value: event.target.value })}
                        {...SENSITIVE_INPUT_PROPS}
                      />
                    ) : (
                      <span className="env-masked env-draft-value" aria-label="Hidden secret value">{MASKED_VALUE}</span>
                    )}
                    <span className="row-actions">
                      {item.secret && (
                        <IconButton
                          type="button"
                          label={`${revealed ? "Hide" : "Reveal"} variable ${index + 1} value`}
                          aria-pressed={revealed}
                          onClick={() => (revealed ? hide(item.id) : reveal(item.id))}
                        >
                          <Icon icon={revealed ? ViewOffSlashIcon : ViewIcon} size={16} />
                        </IconButton>
                      )}
                      <button
                        type="button"
                        className="toggle"
                        role="switch"
                        aria-checked={item.secret}
                        aria-label={`Variable ${index + 1} is secret`}
                        title="Secret"
                        onClick={() => updateDraft(item.id, { secret: !item.secret })}
                      >
                        <span />
                      </button>
                      <IconButton
                        type="button"
                        label={`Remove variable ${index + 1}`}
                        onClick={() => setDrafts(drafts.filter((draft) => draft.id !== item.id))}
                      >
                        <Icon icon={Cancel01Icon} size={16} />
                      </IconButton>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {invalidKeys && (
            <p className="field-error" role="alert">
              Fix the highlighted names: use letters, digits, and _ . - only, and no name twice.
            </p>
          )}
          {invalidValues && (
            <p className="field-error" role="alert">A value contains a control character that cannot be stored.</p>
          )}
          <div className="form-group">
            <label className="field-label" htmlFor={`${id}-strategy`}>Existing variables in {environment.name}</label>
            <select
              id={`${id}-strategy`}
              className="select"
              value={strategy}
              onChange={(event) => {
                setStrategy(event.target.value as EnvImportStrategy);
              }}
            >
              {(Object.keys(STRATEGIES) as EnvImportStrategy[]).map((item) => (
                <option key={item} value={item}>{STRATEGIES[item]}</option>
              ))}
            </select>
          </div>
          {plan && (
            <p className="recovery-hint" role="status">
              {plan.added.length} new · {plan.changed.length} updated · {plan.unchanged.length} unchanged
              {plan.kept.length > 0 && ` · ${plan.kept.length} kept as they are`}
              {plan.removed.length > 0 && ` · ${plan.removed.length} removed`}
            </p>
          )}
          {tooMany && (
            <Alert variant="danger">An environment can hold up to {MAX_ENV_VARIABLES_PER_ENVIRONMENT} variables.</Alert>
          )}
          {plan && plan.removed.length > 0 && (
            <label className="env-confirm">
              <input type="checkbox" checked={confirmRemoval} onChange={(event) => setConfirmedRemoval(event.target.checked ? removalSignature : null)} />
              <span>Remove {plan.removed.join(", ")} from {environment.name}.</span>
            </label>
          )}
          {size !== null && <SizeMeter bytes={size} label="Project size after import" />}
        </div>
      )}
    </Modal>
  );
}
