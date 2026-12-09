"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Add01Icon,
  ArrowLeft01Icon,
  Copy01Icon,
  Delete02Icon,
  Edit02Icon,
  FileImportIcon,
  Settings02Icon,
  StarIcon,
  CodeFolderIcon,
} from "@hugeicons/core-free-icons";
import { Icon } from "@/components/icons";
import { Button, EmptyState, IconButton, Modal } from "@/components/ui";
import { useVaultMutations } from "@/features/vault/data";
import { measureEnvProjectRecordBytes, setProjectFavorite } from "@/lib/env-projects";
import type { EnvVariableV1 } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";
import { CopyEnvDialog } from "./copy-env-dialog";
import { EnvImporter } from "./env-importer";
import { EnvironmentModal } from "./environment-modal";
import { ProjectFormModal } from "./project-form-modal";
import { SizeMeter } from "./size-meter";
import { VariableEditorModal } from "./variable-editor-modal";
import { VariableTable } from "./variable-table";

type Dialog =
  | { type: "variable"; variable?: EnvVariableV1 }
  | { type: "import" }
  | { type: "copy" }
  | { type: "environment"; edit: boolean }
  | { type: "project" }
  | { type: "delete" };

export function ProjectDetail({
  project,
  environmentId,
  onSelectEnvironment,
  onBack,
}: {
  project: EnvProject;
  environmentId: string | null;
  onSelectEnvironment: (environmentId: string | null) => void;
  onBack: () => void;
}) {
  const mutations = useVaultMutations();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const environment = project.environments.find((item) => item.id === environmentId) ?? project.environments[0];
  const bytes = useMemo(
    () => measureEnvProjectRecordBytes({
      environments: project.environments,
      favorite: project.favorite,
      name: project.name,
      notes: project.notes,
    }),
    [project],
  );

  async function toggleFavorite() {
    if (busy) return;
    setBusy(true);
    try {
      await mutations.updateEnvProject(project.id, (value) => setProjectFavorite(value, !value.favorite));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteProject() {
    if (busy) return;
    setBusy(true);
    try {
      await mutations.remove(project.id);
      toast.success(`${project.name} deleted`);
      setDialog(null);
      onBack();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack env-project-detail">
      <div className="env-detail-header">
        <Button className="btn-small" icon={<Icon icon={ArrowLeft01Icon} size={16} />} onClick={onBack}>
          All projects
        </Button>
        <div className="env-detail-title">
          <span className="icon-tile">
            <Icon icon={CodeFolderIcon} size={19} />
          </span>
          <div>
            <h1 className="page-title">{project.name}</h1>
            {project.notes && <p className="page-subtitle env-notes">{project.notes}</p>}
          </div>
          <span className="row-actions">
            <IconButton
              className={project.favorite ? "favorite-action" : ""}
              label={project.favorite ? "Remove from favorites" : "Add to favorites"}
              aria-pressed={project.favorite}
              loading={busy && dialog === null}
              onClick={() => void toggleFavorite()}
            >
              <Icon icon={StarIcon} size={18} />
            </IconButton>
            <IconButton label={`Edit ${project.name}`} onClick={() => setDialog({ type: "project" })}>
              <Icon icon={Edit02Icon} size={18} />
            </IconButton>
            <IconButton className="danger-action" label={`Delete ${project.name}`} onClick={() => setDialog({ type: "delete" })}>
              <Icon icon={Delete02Icon} size={18} />
            </IconButton>
          </span>
        </div>
        <SizeMeter bytes={bytes} />
      </div>

      <div className="env-toolbar">
        <div className="tab-list" role="tablist" aria-label="Environments">
          {project.environments.map((item) => (
            <button
              key={item.id}
              id={`env-tab-${item.id}`}
              className="tab-button env-tab"
              type="button"
              role="tab"
              aria-selected={item.id === environment.id}
              aria-controls="env-panel"
              onClick={() => onSelectEnvironment(item.id)}
            >
              {item.name}
              <span className="env-tab-count">{item.variables.length}</span>
            </button>
          ))}
        </div>
        <IconButton label="Add environment" onClick={() => setDialog({ type: "environment", edit: false })}>
          <Icon icon={Add01Icon} size={18} />
        </IconButton>
        <IconButton label={`Rename or delete ${environment.name}`} onClick={() => setDialog({ type: "environment", edit: true })}>
          <Icon icon={Settings02Icon} size={18} />
        </IconButton>
      </div>

      <section id="env-panel" role="tabpanel" aria-labelledby={`env-tab-${environment.id}`} className="stack">
        <div className="env-actions">
          <Button variant="primary" icon={<Icon icon={Add01Icon} size={16} />} onClick={() => setDialog({ type: "variable" })}>
            Add variable
          </Button>
          <Button icon={<Icon icon={FileImportIcon} size={16} />} onClick={() => setDialog({ type: "import" })}>
            Import .env
          </Button>
          <Button
            icon={<Icon icon={Copy01Icon} size={16} />}
            disabled={environment.variables.length === 0}
            onClick={() => setDialog({ type: "copy" })}
          >
            Copy as .env
          </Button>
        </div>
        {environment.variables.length ? (
          <VariableTable
            project={project}
            environment={environment}
            onEdit={(variable) => setDialog({ type: "variable", variable })}
          />
        ) : (
          <EmptyState
            icon={<Icon icon={CodeFolderIcon} size={29} />}
            title={`No variables in ${environment.name} yet`}
            action={
              <Button variant="primary" onClick={() => setDialog({ type: "import" })}>
                Import a .env file
              </Button>
            }
          >
            Add variables one at a time, or import an existing .env file. It is read on this device only.
          </EmptyState>
        )}
      </section>

      {dialog?.type === "variable" && (
        <VariableEditorModal
          project={project}
          environment={environment}
          variable={dialog.variable}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "import" && (
        <EnvImporter project={project} environment={environment} onClose={() => setDialog(null)} />
      )}
      {dialog?.type === "copy" && <CopyEnvDialog environment={environment} onClose={() => setDialog(null)} />}
      {dialog?.type === "environment" && (
        <EnvironmentModal
          project={project}
          environment={dialog.edit ? environment : undefined}
          onClose={() => setDialog(null)}
          onSaved={onSelectEnvironment}
        />
      )}
      <ProjectFormModal open={dialog?.type === "project"} project={project} onClose={() => setDialog(null)} />
      <Modal
        open={dialog?.type === "delete"}
        onClose={() => setDialog(null)}
        title={`Delete ${project.name}?`}
        description="Every environment and variable in this project is deleted. This cannot be undone."
        loading={busy}
        loadingLabel={`Deleting ${project.name}`}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void deleteProject()}>Delete project</Button>
          </>
        }
      >
        <p className="danger-copy">
          Export an encrypted backup first if you might need these values again.
        </p>
      </Modal>
    </div>
  );
}
