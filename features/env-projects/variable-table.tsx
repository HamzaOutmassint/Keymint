"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Copy01Icon, Delete02Icon, Edit02Icon, ViewIcon, ViewOffSlashIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/icons";
import { Button, IconButton, Modal } from "@/components/ui";
import { copySensitiveText } from "@/features/security/clipboard";
import { logClientActivityThrottled } from "@/features/activity/log-client";
import { useVaultMutations } from "@/features/vault/data";
import { removeVariable } from "@/lib/env-projects";
import type { EnvEnvironmentV1, EnvVariableV1 } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";
import { MASKED_VALUE } from "./sensitive-input";
import { useRevealedValues } from "./use-revealed-values";

/** Notes about characters that are easy to miss when a value is shown. */
function valueNotes(value: string): string[] {
  const notes: string[] = [];
  if (value === "") notes.push("Empty value");
  if (/^\s/.test(value)) notes.push("Starts with whitespace");
  if (/\s$/.test(value)) notes.push("Ends with whitespace");
  if (value.includes("\r")) notes.push("Contains carriage returns");
  if (value.includes("\n")) notes.push(`${value.split("\n").length} lines`);
  return notes;
}

/** Renders a value as text only: never as a link, HTML, or style. */
export function RevealedValue({ value }: { value: string }) {
  const notes = valueNotes(value);
  return (
    <span className="env-value-revealed">
      <code className="env-value">{value}</code>
      {notes.length > 0 && (
        <span className="env-value-notes">
          {notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </span>
      )}
    </span>
  );
}

export function VariableTable({
  project,
  environment,
  onEdit,
}: {
  project: EnvProject;
  environment: EnvEnvironmentV1;
  onEdit: (variable: EnvVariableV1) => void;
}) {
  const mutations = useVaultMutations();
  const { isRevealed, reveal, hide } = useRevealedValues(`${project.id}:${environment.id}`);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function copy(variable: EnvVariableV1) {
    try {
      await copySensitiveText(variable.value);
      if (variable.secret) void logClientActivityThrottled("ENV_VALUE_COPIED", project.id);
      toast.success(`${variable.key} copied; Keymint will try to clear it in 30 seconds`);
    } catch {
      toast.error("The value could not be copied");
    }
  }

  function toggleReveal(variable: EnvVariableV1) {
    if (isRevealed(variable.key)) {
      hide(variable.key);
      return;
    }
    reveal(variable.key);
    void logClientActivityThrottled("ENV_VALUE_REVEALED", project.id);
  }

  async function remove() {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await mutations.updateEnvProject(project.id, (value) => removeVariable(value, environment.id, deleting));
      toast.success(`${deleting} deleted from ${environment.name}`);
      setDeleting(null);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ul className="card env-variable-list" aria-label={`${environment.name} variables`}>
        {environment.variables.map((variable) => {
          const shown = !variable.secret || isRevealed(variable.key);
          return (
            <li key={variable.key} className="env-variable-row">
              <span className="env-key-cell">
                <code className="env-key" title={variable.key}>{variable.key}</code>
                {variable.note && <span className="env-variable-note" title={variable.note}>{variable.note}</span>}
              </span>
              <span className="env-value-cell">
                {shown ? (
                  <RevealedValue value={variable.value} />
                ) : (
                  <span className="env-masked" aria-label="Hidden secret value">
                    {MASKED_VALUE}
                  </span>
                )}
              </span>
              <span className="row-actions">
                {variable.secret && (
                  <IconButton
                    label={`${shown ? "Hide" : "Reveal"} ${variable.key}`}
                    aria-pressed={shown}
                    onClick={() => toggleReveal(variable)}
                  >
                    <Icon icon={shown ? ViewOffSlashIcon : ViewIcon} size={18} />
                  </IconButton>
                )}
                <IconButton label={`Copy ${variable.key}`} onClick={() => void copy(variable)}>
                  <Icon icon={Copy01Icon} size={18} />
                </IconButton>
                <IconButton label={`Edit ${variable.key}`} onClick={() => onEdit(variable)}>
                  <Icon icon={Edit02Icon} size={18} />
                </IconButton>
                <IconButton className="danger-action" label={`Delete ${variable.key}`} onClick={() => setDeleting(variable.key)}>
                  <Icon icon={Delete02Icon} size={18} />
                </IconButton>
              </span>
            </li>
          );
        })}
      </ul>
      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting ?? "variable"}?`}
        description={`It is removed from ${environment.name} only. This cannot be undone.`}
        loading={busy}
        loadingLabel="Deleting variable"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()}>
              Delete variable
            </Button>
          </>
        }
      >
        <p className="danger-copy">Keep a copy elsewhere if a deployment still needs this value.</p>
      </Modal>
    </>
  );
}
