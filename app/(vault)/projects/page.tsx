"use client";

import { useState } from "react";
import { Add01Icon, Alert02Icon, CodeFolderIcon, StarIcon } from "@hugeicons/core-free-icons";
import { Alert, Button, EmptyState, SearchField } from "@/components/ui";
import { KeyMintLoader } from "@/components/ui/keymint-loader";
import { Icon } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { useVaultData } from "@/features/vault/data";
import { ProjectDetail } from "@/features/env-projects/project-detail";
import { ProjectFormModal } from "@/features/env-projects/project-form-modal";
import { useHashSelection } from "@/features/env-projects/use-hash-selection";
import type { EnvProject } from "@/types/vault";

function matches(project: EnvProject, needle: string) {
  if (!needle) return true;
  return project.name.toLocaleLowerCase().includes(needle) ||
    project.environments.some((environment) =>
      environment.name.toLocaleLowerCase().includes(needle) ||
      environment.variables.some((variable) => variable.key.toLocaleLowerCase().includes(needle)));
}

/**
 * Environment projects. The selected project lives in the URL fragment, which
 * is never sent to the server, so opening a project makes no request that
 * identifies it.
 */
export default function ProjectsPage() {
  const query = useVaultData();
  const { projectId, environmentId, select } = useHashSelection();
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const projects = query.data?.envProjects ?? [];
  const selected = projectId ? projects.find((item) => item.id === projectId) : undefined;

  if (selected) {
    return (
      <div className="page projects-page" aria-busy={query.isFetching ? "true" : undefined}>
        <ProjectDetail
          project={selected}
          environmentId={environmentId}
          onSelectEnvironment={(id) => select({ projectId: selected.id, environmentId: id })}
          onBack={() => select({ projectId: null, environmentId: null })}
        />
      </div>
    );
  }

  const needle = filter.trim().toLocaleLowerCase();
  const visible = projects
    .filter((project) => matches(project, needle))
    .sort((left, right) =>
      Number(right.favorite) - Number(left.favorite) || Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

  return (
    <div className="page projects-page" aria-busy={query.isFetching ? "true" : undefined}>
      <PageHeader
        title="Projects"
        description="Environment variables for each project, encrypted on this device. Values are never searchable."
        actions={
          <div className="category-actions">
            {query.isFetching && !query.isPending && (
              <KeyMintLoader size="sm" variant="inline" label="Refreshing projects" />
            )}
            <SearchField
              placeholder="Filter by project or variable name"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <Button variant="primary" icon={<Icon icon={Add01Icon} size={16} />} onClick={() => setCreating(true)}>
              New project
            </Button>
          </div>
        }
      />
      {query.isPending ? (
        <KeyMintLoader variant="section" label="Loading projects" />
      ) : query.isError ? (
        <Alert variant="danger">
          <Icon icon={Alert02Icon} size={17} />
          Projects could not be loaded. Check your connection and try again.
        </Alert>
      ) : visible.length ? (
        <div className="category-grid">
          {visible.map((project) => (
            <button
              key={project.id}
              type="button"
              className="card env-project-card"
              onClick={() => select({ projectId: project.id, environmentId: null })}
            >
              <span className="icon-tile">
                <Icon icon={CodeFolderIcon} size={19} />
              </span>
              <span className="env-project-card-copy">
                <strong>
                  {project.name}
                  {project.favorite && <Icon icon={StarIcon} size={14} className="favorite-action" aria-label="Favorite" />}
                </strong>
                <span className="credential-user">
                  {project.environments.length} {project.environments.length === 1 ? "environment" : "environments"} ·{" "}
                  {project.variableCount} {project.variableCount === 1 ? "variable" : "variables"}
                </span>
                <span className="env-project-envs">
                  {project.environments.map((environment) => environment.name).join(" · ")}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<Icon icon={CodeFolderIcon} size={29} />}
          title={needle ? "No matching projects" : "No projects yet"}
          action={
            needle ? (
              <Button onClick={() => setFilter("")}>Clear filter</Button>
            ) : (
              <Button variant="primary" onClick={() => setCreating(true)}>Create a project</Button>
            )
          }
        >
          {needle
            ? "Try another project, environment, or variable name."
            : "Keep each project's environment variables encrypted in your vault, grouped by Development, Preview, and Production."}
        </EmptyState>
      )}
      <ProjectFormModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => select({ projectId: id, environmentId: null })}
      />
    </div>
  );
}
