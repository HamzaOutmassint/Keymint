"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, Button, FormField, Modal } from "@/components/ui";
import { useVaultMutations } from "@/features/vault/data";
import { logClientActivityThrottled } from "@/features/activity/log-client";
import { EnvProjectOperationError, setVariable, suggestSecret } from "@/lib/env-projects";
import { MAX_ENV_VARIABLE_NOTE_LENGTH, type EnvEnvironmentV1, type EnvVariableV1 } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";
import { envKeySchema, firstIssue } from "./schemas";
import { SENSITIVE_INPUT_PROPS } from "./sensitive-input";
import { REVEAL_DURATION_MS } from "./use-revealed-values";

const FORBIDDEN_VALUE_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** Adds a variable, or edits one. An existing secret is replaced, not shown, unless the user asks to see it. */
export function VariableEditorModal({
  project,
  environment,
  variable,
  onClose,
}: {
  project: EnvProject;
  environment: EnvEnvironmentV1;
  variable?: EnvVariableV1;
  onClose: () => void;
}) {
  const mutations = useVaultMutations();
  const editingSecret = Boolean(variable?.secret);
  const [key, setKey] = useState(variable?.key ?? "");
  const [secret, setSecret] = useState(variable?.secret ?? true);
  const [secretTouched, setSecretTouched] = useState(Boolean(variable));
  // For an existing secret the value field starts hidden: "keep" saves the stored value unchanged.
  const [valueMode, setValueMode] = useState<"keep" | "edit">(editingSecret ? "keep" : "edit");
  const [value, setValue] = useState(editingSecret ? "" : variable?.value ?? "");
  const [note, setNote] = useState(variable?.note ?? "");
  const [keyError, setKeyError] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [showingCurrent, setShowingCurrent] = useState(false);

  // A stored value shown on request hides again like table reveals do: after
  // 30 seconds or when the tab is hidden, unless the user has started editing it.
  const showingUnedited = showingCurrent && valueMode === "edit" && value === variable?.value;
  useEffect(() => {
    if (!showingUnedited) return;
    const hide = () => {
      setValue("");
      setValueMode("keep");
      setShowingCurrent(false);
    };
    const timer = window.setTimeout(hide, REVEAL_DURATION_MS);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hide();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [showingUnedited]);

  function changeKey(next: string) {
    setKey(next);
    setKeyError(undefined);
    if (!secretTouched) setSecret(suggestSecret(next));
  }

  function showCurrentValue() {
    if (!variable) return;
    setValue(variable.value);
    setValueMode("edit");
    setShowingCurrent(true);
    void logClientActivityThrottled("ENV_VALUE_REVEALED", project.id);
  }

  async function save() {
    if (busy) return;
    const keyIssue = firstIssue(envKeySchema.safeParse(key));
    if (keyIssue) {
      setKeyError(keyIssue);
      return;
    }
    if (FORBIDDEN_VALUE_CHARACTER.test(note)) {
      setError("The note contains a control character that cannot be stored.");
      return;
    }
    if (valueMode === "edit" && FORBIDDEN_VALUE_CHARACTER.test(value)) {
      setError("The value contains a control character that cannot be stored.");
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      await mutations.updateEnvProject(project.id, (current) => {
        const latest = current.environments.find((item) => item.id === environment.id)
          ?.variables.find((item) => item.key === variable?.key);
        const nextValue = valueMode === "keep" ? latest?.value ?? "" : value;
        return setVariable(current, environment.id, { key, secret, value: nextValue, note }, variable?.key);
      });
      toast.success(variable ? `${key} updated` : `${key} added to ${environment.name}`);
      onClose();
    } catch (saveError) {
      const message = (saveError as Error).message;
      if (saveError instanceof EnvProjectOperationError && message.includes("already exists")) setKeyError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      large
      onClose={onClose}
      title={variable ? `Edit ${variable.key}` : `Add variable to ${environment.name}`}
      description="The variable is encrypted on this device before it is saved."
      loading={busy}
      loadingLabel="Encrypting variable"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            {variable ? "Save" : "Add variable"}
          </Button>
        </>
      }
    >
      <div className="stack">
        <FormField label="Name" htmlFor="env-variable-key" error={keyError}>
          <input
            id="env-variable-key"
            className="input env-mono"
            data-autofocus
            maxLength={256}
            placeholder="DATABASE_URL"
            value={key}
            onChange={(event) => changeKey(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
            }}
            {...SENSITIVE_INPUT_PROPS}
          />
        </FormField>
        {valueMode === "keep" ? (
          <div className="form-group">
            <span className="field-label">Value</span>
            <div className="env-value-kept">
              <span>The current value stays hidden and unchanged.</span>
              <div className="recovery-actions">
                <Button type="button" className="btn-small" onClick={() => setValueMode("edit")}>
                  Replace value
                </Button>
                <Button type="button" className="btn-small" onClick={showCurrentValue}>
                  Show current value
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <FormField
            label="Value"
            htmlFor="env-variable-value"
            description={editingSecret && !value ? "Enter the new value. The previous value is replaced when you save." : "Multi-line values such as private keys are supported."}
          >
            <textarea
              id="env-variable-value"
              className="textarea env-mono env-value-input"
              rows={4}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              {...SENSITIVE_INPUT_PROPS}
            />
          </FormField>
        )}
        <FormField
          label="Note"
          htmlFor="env-variable-note"
          description="Optional. What this variable is for, so you remember later."
        >
          <textarea
            id="env-variable-note"
            className="textarea env-note-input"
            rows={2}
            maxLength={MAX_ENV_VARIABLE_NOTE_LENGTH}
            placeholder="Stripe secret key for the checkout service"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <div className="env-secret-setting">
          <div>
            <strong id="env-variable-secret-label">Secret</strong>
            <p>
              Secret values are masked until you reveal them. Every value is encrypted either way.
            </p>
          </div>
          <button
            type="button"
            className="toggle"
            role="switch"
            aria-checked={secret}
            aria-labelledby="env-variable-secret-label"
            onClick={() => {
              setSecret(!secret);
              setSecretTouched(true);
            }}
          >
            <span />
          </button>
        </div>
        {!secret && !suggestSecret(key) && (
          <p className="recovery-hint">
            Variables with this prefix are embedded in client bundles. Make sure this value is not a secret.
          </p>
        )}
        {error && <Alert variant="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
