// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CopyEnvDialog } from "@/features/env-projects/copy-env-dialog";
import { EnvImporter } from "@/features/env-projects/env-importer";
import { SizeMeter } from "@/features/env-projects/size-meter";
import { VariableEditorModal } from "@/features/env-projects/variable-editor-modal";
import { VariableTable } from "@/features/env-projects/variable-table";
import { REVEAL_DURATION_MS } from "@/features/env-projects/use-revealed-values";
import { MAX_ENV_INPUT_BYTES } from "@/lib/env-file";
import { MAX_RECORD_PLAINTEXT_BYTES, type EnvEnvironmentV1, type EnvProjectValueV1 } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";

const mocks = vi.hoisted(() => ({
  updateEnvProject: vi.fn(),
  copySensitiveText: vi.fn(),
  logClientActivity: vi.fn(),
  logClientActivityThrottled: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/features/vault/data", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/features/vault/data")>(),
  useVaultMutations: () => ({ updateEnvProject: mocks.updateEnvProject }),
}));
vi.mock("@/features/security/clipboard", () => ({ copySensitiveText: mocks.copySensitiveText }));
vi.mock("@/features/activity/log-client", () => ({
  logClientActivity: mocks.logClientActivity,
  logClientActivityThrottled: mocks.logClientActivityThrottled,
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));

const AT = "2026-12-08T12:00:00.000Z";
const SENTINEL = "sentinel-secret-5d8e1f";
const DEV = "33333333-3333-4333-8333-333333333333";

function environment(variables = [
  { key: "DATABASE_URL", secret: true, value: SENTINEL },
  { key: "NEXT_PUBLIC_SITE_URL", secret: false, value: "https://example.test" },
], name = "Development"): EnvEnvironmentV1 {
  return { id: DEV, name, variables };
}

function project(env = environment()): EnvProject {
  return {
    id: "project-1", name: "Billing API", notes: "", favorite: false, environments: [env],
    variableCount: env.variables.length, createdAt: AT, updatedAt: AT,
  };
}

function valueOf(item: EnvProject): EnvProjectValueV1 {
  return { environments: item.environments, favorite: item.favorite, name: item.name, notes: item.notes };
}

/** Runs the update function the component passed to updateEnvProject. */
function appliedUpdate(item: EnvProject, call = 0): EnvProjectValueV1 {
  const update = mocks.updateEnvProject.mock.calls[call][1] as (value: EnvProjectValueV1) => EnvProjectValueV1;
  return update(valueOf(item));
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateEnvProject.mockResolvedValue(undefined);
  mocks.copySensitiveText.mockResolvedValue(undefined);
  mocks.logClientActivity.mockResolvedValue(undefined);
  mocks.logClientActivityThrottled.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVisibility("visible");
});

describe("variable table", () => {
  it("keeps masked values out of the DOM and shows non-secret values", () => {
    render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    expect(document.body.innerHTML).not.toContain(SENTINEL);
    expect(screen.getByLabelText("Hidden secret value")).toHaveTextContent("••••••••");
    expect(screen.getByText("https://example.test")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reveal NEXT_PUBLIC_SITE_URL" })).not.toBeInTheDocument();
  });

  it("reveals a secret, logs it, and hides it again after 30 seconds", () => {
    vi.useFakeTimers();
    render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal DATABASE_URL" }));
    expect(screen.getByText(SENTINEL)).toBeVisible();
    expect(mocks.logClientActivityThrottled).toHaveBeenCalledExactlyOnceWith("ENV_VALUE_REVEALED", "project-1");
    act(() => vi.advanceTimersByTime(REVEAL_DURATION_MS - 1));
    expect(screen.getByText(SENTINEL)).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(document.body.innerHTML).not.toContain(SENTINEL);
  });

  it("hides revealed values when the page is hidden", () => {
    render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal DATABASE_URL" }));
    expect(screen.getByText(SENTINEL)).toBeVisible();
    act(() => setVisibility("hidden"));
    expect(document.body.innerHTML).not.toContain(SENTINEL);
  });

  it("hides revealed values when another environment is shown", () => {
    const view = render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal DATABASE_URL" }));
    const other = { ...environment(), id: "44444444-4444-4444-8444-444444444444", name: "Production" };
    view.rerender(<VariableTable project={project()} environment={other} onEdit={vi.fn()} />);
    expect(document.body.innerHTML).not.toContain(SENTINEL);
  });

  it("copies through the clearing clipboard and logs only secret copies", async () => {
    render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy DATABASE_URL" }));
    await waitFor(() => expect(mocks.copySensitiveText).toHaveBeenCalledWith(SENTINEL));
    expect(mocks.logClientActivityThrottled).toHaveBeenCalledExactlyOnceWith("ENV_VALUE_COPIED", "project-1");
    fireEvent.click(screen.getByRole("button", { name: "Copy NEXT_PUBLIC_SITE_URL" }));
    await waitFor(() => expect(mocks.copySensitiveText).toHaveBeenCalledTimes(2));
    expect(mocks.logClientActivityThrottled).toHaveBeenCalledTimes(1);
    for (const call of [...mocks.toastSuccess.mock.calls, ...mocks.toastError.mock.calls]) {
      expect(String(call[0])).not.toContain(SENTINEL);
    }
  });

  it("asks before deleting a variable", async () => {
    render(<VariableTable project={project()} environment={environment()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete DATABASE_URL" }));
    expect(mocks.updateEnvProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete variable" }));
    await waitFor(() => expect(mocks.updateEnvProject).toHaveBeenCalledTimes(1));
    expect(appliedUpdate(project()).environments[0].variables.map((item) => item.key)).toEqual(["NEXT_PUBLIC_SITE_URL"]);
  });
});

describe("variable editor", () => {
  it("uses plain text fields that password managers, autofill, and grammar tools ignore", () => {
    render(<VariableEditorModal project={project()} environment={environment()} onClose={vi.fn()} />);
    expect(document.querySelector("input[type=password]")).toBeNull();
    expect(document.querySelector("form")).toBeNull();
    for (const field of [screen.getByLabelText("Name"), screen.getByLabelText("Value")]) {
      expect(field).toHaveAttribute("autocomplete", "off");
      expect(field).toHaveAttribute("spellcheck", "false");
      expect(field).toHaveAttribute("translate", "no");
      expect(field).toHaveAttribute("data-1p-ignore", "true");
      expect(field).toHaveAttribute("data-lpignore", "true");
      expect(field).toHaveAttribute("data-bwignore", "true");
      expect(field).toHaveAttribute("data-gramm", "false");
      expect(field).not.toHaveAttribute("name");
    }
  });

  it("does not render an existing secret until asked, and keeps it when saving", async () => {
    const variable = environment().variables[0];
    render(<VariableEditorModal project={project()} environment={environment()} variable={variable} onClose={vi.fn()} />);
    expect(document.body.innerHTML).not.toContain(SENTINEL);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "PRIMARY_DATABASE_URL" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateEnvProject).toHaveBeenCalledTimes(1));
    expect(appliedUpdate(project()).environments[0].variables[0]).toEqual({ key: "PRIMARY_DATABASE_URL", secret: true, value: SENTINEL });
  });

  it("logs when the current value is shown", () => {
    const variable = environment().variables[0];
    render(<VariableEditorModal project={project()} environment={environment()} variable={variable} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Show current value" }));
    expect(screen.getByLabelText("Value")).toHaveValue(SENTINEL);
    expect(mocks.logClientActivityThrottled).toHaveBeenCalledExactlyOnceWith("ENV_VALUE_REVEALED", "project-1");
  });

  it("hides a shown value again after 30 seconds or when the page is hidden", () => {
    vi.useFakeTimers();
    const variable = environment().variables[0];
    render(<VariableEditorModal project={project()} environment={environment()} variable={variable} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Show current value" }));
    act(() => vi.advanceTimersByTime(29_000));
    expect(screen.getByLabelText("Value")).toHaveValue(SENTINEL);
    act(() => vi.advanceTimersByTime(1_000));
    expect(document.body.innerHTML).not.toContain(SENTINEL);
    expect(screen.getByRole("button", { name: "Show current value" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show current value" }));
    expect(screen.getByLabelText("Value")).toHaveValue(SENTINEL);
    act(() => setVisibility("hidden"));
    expect(document.body.innerHTML).not.toContain(SENTINEL);
  });

  it("keeps a shown value once the user starts editing it", () => {
    vi.useFakeTimers();
    const variable = environment().variables[0];
    render(<VariableEditorModal project={project()} environment={environment()} variable={variable} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Show current value" }));
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: `${SENTINEL}-edited` } });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByLabelText("Value")).toHaveValue(`${SENTINEL}-edited`);
  });

  it("suggests public prefixes as non-secret until the toggle is touched", () => {
    render(<VariableEditorModal project={project()} environment={environment()} onClose={vi.fn()} />);
    const toggle = screen.getByRole("switch", { name: "Secret" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "VITE_API_URL" } });
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });
});

describe("copy as .env", () => {
  const variables = [
    { key: "OK", secret: true, value: "1" },
    { key: "HARD", secret: true, value: "it's $HOME" },
    { key: "EXPANDS", secret: false, value: "$HOME/app" },
  ];

  it("lists left-out and expandable keys, and needs a confirmation for production", async () => {
    render(<CopyEnvDialog environment={environment(variables, "Production")} onClose={vi.fn()} />);
    expect(screen.getByText(/left out/)).toHaveTextContent("HARD");
    expect(screen.getByText(/expand/)).toHaveTextContent("EXPANDS");
    const copy = screen.getByRole("button", { name: "Copy to clipboard" });
    expect(copy).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(copy);
    await waitFor(() => expect(mocks.copySensitiveText).toHaveBeenCalledWith("OK=1\nEXPANDS='$HOME/app'\n"));
    expect(mocks.logClientActivity).toHaveBeenCalledExactlyOnceWith("ENV_FILE_COPIED");
  });

  it("copies a non-production environment without the extra confirmation", async () => {
    render(<CopyEnvDialog environment={environment()} onClose={vi.fn()} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy to clipboard" }));
    await waitFor(() => expect(mocks.copySensitiveText).toHaveBeenCalledTimes(1));
  });
});

describe(".env importer", () => {
  const pasted = `# local\nDATABASE_URL="${SENTINEL}"\nNEXT_PUBLIC_SITE_URL=https://example.test\nBROKEN: value`;

  function detectPasted(text: string, item = project(environment([]))) {
    render(<EnvImporter project={item} environment={item.environments[0]} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Or paste the variables"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Detect variables" }));
  }

  it("previews pasted variables masked, with ignored lines by number only", () => {
    detectPasted(pasted);
    expect(screen.getByText(/Detected 2 variables/)).toBeVisible();
    expect(screen.getByText("Line 4: no = sign after the name")).toBeVisible();
    expect(document.body.innerHTML).not.toContain(SENTINEL);
    expect(document.body.innerHTML).not.toContain("BROKEN");
    expect(screen.getByRole("switch", { name: "Variable 2 is secret" })).toHaveAttribute("aria-checked", "false");
  });

  it("clears the pasted text after detection", () => {
    detectPasted(pasted);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Or paste the variables")).toHaveValue("");
  });

  it("imports without a per-save event, then logs one import event", async () => {
    const item = project(environment([]));
    detectPasted(pasted, item);
    fireEvent.click(screen.getByRole("button", { name: "Import 2 variables" }));
    await waitFor(() => expect(mocks.logClientActivity).toHaveBeenCalledExactlyOnceWith("ENV_FILE_IMPORTED"));
    expect(mocks.updateEnvProject).toHaveBeenCalledWith("project-1", expect.any(Function), { log: false });
    expect(appliedUpdate(item).environments[0].variables).toEqual([
      { key: "DATABASE_URL", secret: true, value: SENTINEL },
      { key: "NEXT_PUBLIC_SITE_URL", secret: false, value: "https://example.test" },
    ]);
  });

  it("needs a confirmation before replacing removes variables", () => {
    detectPasted("NEW=1", project());
    fireEvent.change(screen.getByLabelText(/Existing variables in/), { target: { value: "replace" } });
    const importButton = screen.getByRole("button", { name: "Import 1 variable" });
    expect(importButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(importButton).toBeEnabled();
  });

  it("blocks an import that would not fit in one encrypted record", () => {
    const half = "a".repeat(Math.ceil(MAX_RECORD_PLAINTEXT_BYTES / 2));
    detectPasted(`A=${half}\nB=${half}`);
    expect(screen.getByRole("alert")).toHaveTextContent("Too large to save");
    expect(screen.getByRole("button", { name: "Import 2 variables" })).toBeDisabled();
  });

  it("rejects files over 128 KiB and files that are not valid UTF-8", async () => {
    const item = project(environment([]));
    render(<EnvImporter project={item} environment={item.environments[0]} onClose={vi.fn()} />);
    const input = screen.getByLabelText(".env file");
    expect(input).not.toHaveAttribute("accept");
    fireEvent.change(input, { target: { files: [new File(["A=".padEnd(MAX_ENV_INPUT_BYTES + 1, "x")], ".env")] } });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("That file is larger than 128 KiB"));
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x41, 0x3d, 0xff, 0xfe])], ".env.local")] } });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("The file could not be read as UTF-8 text"));
    expect(screen.queryByText(/Detected/)).not.toBeInTheDocument();
  });

  it("reads a valid file", async () => {
    const item = project(environment([]));
    render(<EnvImporter project={item} environment={item.environments[0]} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(".env file"), { target: { files: [new File([pasted], ".env.production")] } });
    expect(await screen.findByText(/Detected 2 variables/)).toBeVisible();
    expect(document.body.innerHTML).not.toContain(SENTINEL);
  });
});

describe("size meter", () => {
  it("warns at 75% and blocks over the limit", () => {
    const view = render(<SizeMeter bytes={MAX_RECORD_PLAINTEXT_BYTES * 0.8} />);
    expect(document.querySelector(".env-size-warn")).not.toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    view.rerender(<SizeMeter bytes={MAX_RECORD_PLAINTEXT_BYTES + 1} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Too large to save");
  });
});
