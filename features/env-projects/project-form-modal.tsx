"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button, FormField, Modal } from "@/components/ui";
import { useVaultMutations } from "@/features/vault/data";
import { createEnvProject, updateProjectDetails } from "@/lib/env-projects";
import type { EnvProject } from "@/types/vault";
import { envProjectSchema } from "./schemas";

/** Creates a project, or edits an existing project's name and notes. */
export function ProjectFormModal({
  open,
  project,
  onClose,
  onCreated,
}: {
  open: boolean;
  project?: EnvProject;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  if (!open) return null;
  return <ProjectForm project={project} onClose={onClose} onCreated={onCreated} />;
}

function ProjectForm({
  project,
  onClose,
  onCreated,
}: {
  project?: EnvProject;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const mutations = useVaultMutations();
  const [name, setName] = useState(project?.name ?? "");
  const [notes, setNotes] = useState(project?.notes ?? "");
  const [errors, setErrors] = useState<{ name?: string; notes?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    const parsed = envProjectSchema.safeParse({ name, notes });
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      setErrors({ name: fields.name?.[0], notes: fields.notes?.[0] });
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      if (project) {
        await mutations.updateEnvProject(project.id, (value) => updateProjectDetails(value, parsed.data));
        toast.success("Project updated");
      } else {
        const saved = await mutations.saveEnvProject(createEnvProject(parsed.data.name, parsed.data.notes));
        toast.success("Project created with Development, Preview, and Production environments");
        onCreated?.(saved.id);
      }
      onClose();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={project ? "Edit project" : "New project"}
      description="The project name and notes are encrypted with your vault like every variable."
      loading={busy}
      loadingLabel={project ? "Encrypting project" : "Creating encrypted project"}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>
            {project ? "Save" : "Create project"}
          </Button>
        </>
      }
    >
      <div
        className="stack"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
            event.preventDefault();
            void submit();
          }
        }}
      >
        <FormField label="Project name" htmlFor="env-project-name" error={errors.name}>
          <input
            id="env-project-name"
            className="input"
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            maxLength={120}
            placeholder="My web app"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <FormField label="Notes" htmlFor="env-project-notes" error={errors.notes} description="Optional. Do not put secret values here; add them as variables.">
          <textarea
            id="env-project-notes"
            className="textarea"
            autoComplete="off"
            spellCheck={false}
            maxLength={2000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FormField>
      </div>
    </Modal>
  );
}
