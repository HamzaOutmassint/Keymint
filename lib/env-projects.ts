import {
  canonicalizeJson,
  encodeUtf8,
  envEnvironmentNameIdentity,
  ENV_KEY_PATTERN,
  MAX_ENV_ENVIRONMENTS,
  MAX_ENV_VARIABLE_NOTE_LENGTH,
  MAX_ENV_VARIABLES_PER_ENVIRONMENT,
  MAX_RECORD_PLAINTEXT_BYTES,
  type EnvEnvironmentV1,
  type EnvProjectValueV1,
  type EnvVariableV1,
} from "@/lib/vault-crypto";

export const DEFAULT_ENVIRONMENT_NAMES = ["Development", "Preview", "Production"] as const;

/** Prefixes of variables that frameworks embed in client bundles, so they are rarely secret. */
export const PUBLIC_KEY_PREFIXES = [
  "NEXT_PUBLIC_",
  "VITE_",
  "PUBLIC_",
  "EXPO_PUBLIC_",
  "REACT_APP_",
  "NUXT_PUBLIC_",
  "GATSBY_",
] as const;

/** A failed project edit. Messages name keys and environments, never values. */
export class EnvProjectOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvProjectOperationError";
  }
}

/** Suggests whether a newly imported variable should be masked. */
export function suggestSecret(key: string): boolean {
  return !PUBLIC_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Builds a stored variable. A blank note is left out rather than stored empty,
 * and a non-blank one is trimmed, which is the only form the validator accepts.
 */
export function buildVariable(fields: { key: string; secret: boolean; value: string; note?: string }): EnvVariableV1 {
  const note = fields.note?.trim() ?? "";
  if (Array.from(note).length > MAX_ENV_VARIABLE_NOTE_LENGTH) {
    throw new EnvProjectOperationError(`A note can have at most ${MAX_ENV_VARIABLE_NOTE_LENGTH} characters.`);
  }
  const base = { key: fields.key, secret: fields.secret, value: fields.value };
  return note ? { ...base, note } : base;
}

/** True when the environment name looks like production, which deserves an extra confirmation. */
export function isProductionLike(name: string): boolean {
  return /prod/i.test(name);
}

/**
 * Measures the canonical plaintext size the record will have when encrypted,
 * using the largest possible metadata (20-digit revision, unfavourited), so a
 * later metadata-only change can never push a saved project over the limit.
 */
export function measureEnvProjectRecordBytes(value: EnvProjectValueV1): number {
  return encodeUtf8(canonicalizeJson({
    createdAt: "2000-01-01T00:00:00.000Z",
    id: "00000000-0000-4000-8000-000000000000",
    payloadVersion: 1,
    revision: "18446744073709551615",
    type: "envProject",
    updatedAt: "2000-01-01T00:00:00.000Z",
    value: { ...value, favorite: false },
  })).byteLength;
}

/** Throws when the project would no longer fit in one encrypted record. */
export function assertEnvProjectFits(value: EnvProjectValueV1): void {
  if (measureEnvProjectRecordBytes(value) > MAX_RECORD_PLAINTEXT_BYTES) {
    throw new EnvProjectOperationError("This project is too large to save. Move some variables to another project.");
  }
}

/** Creates a new project with the default Development, Preview, and Production environments. */
export function createEnvProject(name: string, notes = ""): EnvProjectValueV1 {
  return {
    environments: DEFAULT_ENVIRONMENT_NAMES.map((environmentName) => ({
      id: crypto.randomUUID(),
      name: environmentName,
      variables: [],
    })),
    favorite: false,
    name: name.trim(),
    notes,
  };
}

function findEnvironment(value: EnvProjectValueV1, environmentId: string): EnvEnvironmentV1 {
  const environment = value.environments.find((item) => item.id === environmentId);
  if (!environment) throw new EnvProjectOperationError("This environment no longer exists. It may have been changed in another tab.");
  return environment;
}

function replaceEnvironment(
  value: EnvProjectValueV1,
  environmentId: string,
  update: (environment: EnvEnvironmentV1) => EnvEnvironmentV1,
): EnvProjectValueV1 {
  findEnvironment(value, environmentId);
  return {
    ...value,
    environments: value.environments.map((item) => (item.id === environmentId ? update(item) : item)),
  };
}

function assertEnvironmentName(value: EnvProjectValueV1, name: string, exceptId?: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new EnvProjectOperationError("Enter an environment name.");
  const identity = envEnvironmentNameIdentity(trimmed);
  if (value.environments.some((item) => item.id !== exceptId && envEnvironmentNameIdentity(item.name) === identity)) {
    throw new EnvProjectOperationError(`An environment named ${trimmed} already exists.`);
  }
  return trimmed;
}

/** Updates the project's name and notes. */
export function updateProjectDetails(value: EnvProjectValueV1, details: { name: string; notes: string }): EnvProjectValueV1 {
  return { ...value, name: details.name.trim(), notes: details.notes };
}

/** Sets or clears the project's favourite flag. */
export function setProjectFavorite(value: EnvProjectValueV1, favorite: boolean): EnvProjectValueV1 {
  return { ...value, favorite };
}

/** Adds an environment, optionally copying the variables of an existing one. */
export function addEnvironment(value: EnvProjectValueV1, name: string, copyFromId?: string): EnvProjectValueV1 {
  if (value.environments.length >= MAX_ENV_ENVIRONMENTS) {
    throw new EnvProjectOperationError(`A project can have at most ${MAX_ENV_ENVIRONMENTS} environments.`);
  }
  const variables = copyFromId ? findEnvironment(value, copyFromId).variables.map((item) => ({ ...item })) : [];
  return {
    ...value,
    environments: [...value.environments, { id: crypto.randomUUID(), name: assertEnvironmentName(value, name), variables }],
  };
}

/** Renames an environment. */
export function renameEnvironment(value: EnvProjectValueV1, environmentId: string, name: string): EnvProjectValueV1 {
  const trimmed = assertEnvironmentName(value, name, environmentId);
  return replaceEnvironment(value, environmentId, (environment) => ({ ...environment, name: trimmed }));
}

/** Removes an environment; a project always keeps at least one. */
export function removeEnvironment(
  value: EnvProjectValueV1,
  environmentId: string,
  /** Keys the user saw when confirming; deleting anything else is refused. */
  confirmedKeys?: readonly string[],
): EnvProjectValueV1 {
  const environment = findEnvironment(value, environmentId);
  if (value.environments.length <= 1) throw new EnvProjectOperationError("A project needs at least one environment.");
  if (confirmedKeys) {
    const confirmed = new Set(confirmedKeys);
    if (environment.variables.some((item) => !confirmed.has(item.key))) {
      throw new EnvProjectOperationError(
        `Variables were added to ${environment.name} after you opened this dialog. Review them before deleting it.`,
      );
    }
  }
  return { ...value, environments: value.environments.filter((item) => item.id !== environmentId) };
}

/**
 * Adds or edits one variable. `originalKey` identifies the variable being
 * edited, so renaming its key keeps its position in the list.
 */
export function setVariable(
  value: EnvProjectValueV1,
  environmentId: string,
  variable: EnvVariableV1,
  originalKey?: string,
): EnvProjectValueV1 {
  if (!ENV_KEY_PATTERN.test(variable.key)) {
    throw new EnvProjectOperationError("Use letters, digits, and underscores, starting with a letter or underscore.");
  }
  return replaceEnvironment(value, environmentId, (environment) => {
    const conflict = environment.variables.some((item) => item.key === variable.key && item.key !== originalKey);
    if (conflict) throw new EnvProjectOperationError(`${variable.key} already exists in ${environment.name}.`);
    const next = buildVariable(variable);
    if (originalKey !== undefined) {
      if (!environment.variables.some((item) => item.key === originalKey)) {
        throw new EnvProjectOperationError(`${originalKey} no longer exists. It may have been changed in another tab.`);
      }
      return { ...environment, variables: environment.variables.map((item) => (item.key === originalKey ? next : item)) };
    }
    if (environment.variables.length >= MAX_ENV_VARIABLES_PER_ENVIRONMENT) {
      throw new EnvProjectOperationError(`An environment can have at most ${MAX_ENV_VARIABLES_PER_ENVIRONMENT} variables.`);
    }
    return { ...environment, variables: [...environment.variables, next] };
  });
}

/** Removes one variable. */
export function removeVariable(value: EnvProjectValueV1, environmentId: string, key: string): EnvProjectValueV1 {
  return replaceEnvironment(value, environmentId, (environment) => {
    if (!environment.variables.some((item) => item.key === key)) {
      throw new EnvProjectOperationError(`${key} no longer exists. It may have been changed in another tab.`);
    }
    return { ...environment, variables: environment.variables.filter((item) => item.key !== key) };
  });
}

/** Changes only whether a variable is masked. */
export function setVariableSecret(value: EnvProjectValueV1, environmentId: string, key: string, secret: boolean): EnvProjectValueV1 {
  const environment = findEnvironment(value, environmentId);
  const variable = environment.variables.find((item) => item.key === key);
  if (!variable) throw new EnvProjectOperationError(`${key} no longer exists. It may have been changed in another tab.`);
  return setVariable(value, environmentId, { ...variable, secret }, key);
}

/**
 * How an import combines with an environment's existing variables:
 * `add` keeps existing values, `overwrite` replaces values of matching keys,
 * and `replace` makes the environment exactly the imported list.
 */
export type EnvImportStrategy = "add" | "overwrite" | "replace";

export type EnvImportPlan = {
  added: string[];
  changed: string[];
  unchanged: string[];
  kept: string[];
  removed: string[];
  variables: EnvVariableV1[];
};

/** Computes the merged variable list and a key-only summary, without rendering any value. */
export function planEnvImport(
  existing: readonly EnvVariableV1[],
  imported: readonly EnvVariableV1[],
  strategy: EnvImportStrategy,
): EnvImportPlan {
  const plan: EnvImportPlan = { added: [], changed: [], unchanged: [], kept: [], removed: [], variables: [] };
  const importedByKey = new Map(imported.map((item) => [item.key, item]));
  const existingByKey = new Map(existing.map((item) => [item.key, item]));

  if (strategy === "replace") {
    for (const item of existing) if (!importedByKey.has(item.key)) plan.removed.push(item.key);
    for (const item of imported) {
      const current = existingByKey.get(item.key);
      if (!current) plan.added.push(item.key);
      else if (current.value === item.value && current.secret === item.secret) plan.unchanged.push(item.key);
      else plan.changed.push(item.key);
      plan.variables.push(buildVariable({ ...item, note: item.note ?? current?.note }));
    }
    return plan;
  }

  for (const item of existing) {
    const incoming = importedByKey.get(item.key);
    if (!incoming) {
      plan.variables.push({ ...item });
    } else if (strategy === "overwrite") {
      // The preview starts each row at the stored masking choice, so a
      // different `secret` here is a change the user made on purpose.
      if (incoming.value === item.value && incoming.secret === item.secret) plan.unchanged.push(item.key);
      else plan.changed.push(item.key);
      plan.variables.push(buildVariable({ key: item.key, secret: incoming.secret, value: incoming.value, note: incoming.note ?? item.note }));
    } else if (incoming.value === item.value) {
      plan.unchanged.push(item.key);
      plan.variables.push({ ...item });
    } else {
      plan.kept.push(item.key);
      plan.variables.push({ ...item });
    }
  }
  for (const item of imported) {
    if (existingByKey.has(item.key)) continue;
    plan.added.push(item.key);
    plan.variables.push({ ...item });
  }
  return plan;
}

/** Applies an import to one environment. */
export function applyEnvImport(
  value: EnvProjectValueV1,
  environmentId: string,
  imported: readonly EnvVariableV1[],
  strategy: EnvImportStrategy,
  /**
   * Keys the user agreed to remove. When the stored environment has changed
   * since the preview, for example in another tab, removing a key they never
   * saw is refused instead of applied.
   */
  confirmedRemovals: readonly string[] = [],
): EnvProjectValueV1 {
  return replaceEnvironment(value, environmentId, (environment) => {
    const plan = planEnvImport(environment.variables, imported, strategy);
    const confirmed = new Set(confirmedRemovals);
    if (plan.removed.some((key) => !confirmed.has(key))) {
      throw new EnvProjectOperationError(
        `${environment.name} changed while you were reviewing this import. Check the summary and import again.`,
      );
    }
    if (plan.variables.length > MAX_ENV_VARIABLES_PER_ENVIRONMENT) {
      throw new EnvProjectOperationError(`An environment can have at most ${MAX_ENV_VARIABLES_PER_ENVIRONMENT} variables.`);
    }
    return { ...environment, variables: plan.variables };
  });
}
