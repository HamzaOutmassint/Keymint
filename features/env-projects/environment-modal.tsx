"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Alert, Button, FormField, Modal } from "@/components/ui";
import { useVaultMutations } from "@/features/vault/data";
import { addEnvironment, removeEnvironment, renameEnvironment } from "@/lib/env-projects";
import type { EnvEnvironmentV1 } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";
import { envEnvironmentNameSchema, firstIssue } from "./schemas";

/** Adds an environment (optionally copying another), or renames or deletes one. */
export function EnvironmentModal({
  project,
  environment,
  onClose,
  onSaved,
}: {
  project: EnvProject;
  environment?: EnvEnvironmentV1;
  onClose: () => void;
  onSaved: (environmentId: string | null) => void;
}) {
  const mutations = useVaultMutations();
  const [name, setName] = useState(environment?.name ?? "");
  const [copyFrom, setCopyFrom] = useState("");
  const [nameError, setNameError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (busy) return;
    const issue = firstIssue(envEnvironmentNameSchema.safeParse(name));
    if (issue) {
      setNameError(issue);
      return;
    }
    setBusy(true);
    try {
      if (environment) {
        await mutations.updateEnvProject(project.id, (value) => renameEnvironment(value, environment.id, name));
        toast.success("Environment renamed");
        onSaved(environment.id);
      } else {
        const saved = await mutations.updateEnvProject(project.id, (value) => addEnvironment(value, name, copyFrom || undefined));
        const environments = (saved.value as { environments: EnvEnvironmentV1[] }).environments;
        toast.success(`${name.trim()} added`);
        onSaved(environments[environments.length - 1]?.id ?? null);
      }
      onClose();
    } catch (error) {
      setNameError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!environment || busy) return;
    setBusy(true);
    try {
      const confirmedKeys = environment.variables.map((item) => item.key);
      await mutations.updateEnvProject(project.id, (value) => removeEnvironment(value, environment.id, confirmedKeys));
      toast.success(`${environment.name} deleted`);
      onSaved(null);
      onClose();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (confirmDelete && environment) {
    return (
      <Modal
        open
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${environment.name}?`}
        description={`Its ${environment.variables.length} ${environment.variables.length === 1 ? "variable is" : "variables are"} deleted with it. This cannot be undone.`}
        loading={busy}
        loadingLabel="Deleting environment"
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()}>Delete environment</Button>
          </>
        }
      >
        <p className="danger-copy">Keep a copy elsewhere if a deployment still needs these values.</p>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={environment ? `Rename ${environment.name}` : "Add environment"}
      loading={busy}
      loadingLabel="Encrypting project"
      footer={
        <>
          {environment && project.environments.length > 1 && (
            <Button variant="danger" className="env-footer-start" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            {environment ? "Save" : "Add environment"}
          </Button>
        </>
      }
    >
      <div className="stack">
        <FormField label="Environment name" htmlFor="env-environment-name" error={nameError}>
          <input
            id="env-environment-name"
            className="input"
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            maxLength={40}
            placeholder="Staging"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
            }}
          />
        </FormField>
        {!environment && (
          <FormField label="Start from" htmlFor="env-environment-copy">
            <select id="env-environment-copy" className="select" value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
              <option value="">An empty environment</option>
              {project.environments.map((item) => (
                <option key={item.id} value={item.id}>A copy of {item.name}</option>
              ))}
            </select>
          </FormField>
        )}
        {!environment && copyFrom && (
          <Alert>Copied values stay in this project only and are encrypted like the originals.</Alert>
        )}
      </div>
    </Modal>
  );
}
