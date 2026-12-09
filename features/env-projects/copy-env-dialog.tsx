"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Alert, Button, Modal } from "@/components/ui";
import { copySensitiveText } from "@/features/security/clipboard";
import { logClientActivity } from "@/features/activity/log-client";
import { serializeEnvFile } from "@/lib/env-file";
import { isProductionLike } from "@/lib/env-projects";
import type { EnvEnvironmentV1 } from "@/lib/vault-crypto";

/**
 * Copies one environment to the clipboard in `.env` format after an explicit
 * confirmation. There is deliberately no download: a `.env` file on disk is
 * unencrypted. The serialized text exists only for the copy.
 */
export function CopyEnvDialog({
  environment,
  onClose,
}: {
  environment: EnvEnvironmentV1;
  onClose: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only key lists are kept; the text itself is serialized again when copying.
  const summary = useMemo(() => {
    const { skipped, expandable } = serializeEnvFile(environment.variables);
    return { skipped, expandable, count: environment.variables.length - skipped.length };
  }, [environment.variables]);
  const production = isProductionLike(environment.name);
  const secretCount = environment.variables.filter((item) => item.secret).length;

  async function copy() {
    if (busy) return;
    setBusy(true);
    try {
      await copySensitiveText(serializeEnvFile(environment.variables).text);
      await logClientActivity("ENV_FILE_COPIED");
      toast.success(`${environment.name} copied as .env; Keymint will try to clear it in 30 seconds`);
      onClose();
    } catch {
      toast.error("The variables could not be copied");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Copy ${environment.name} as .env`}
      description={`${summary.count} ${summary.count === 1 ? "variable" : "variables"}, including ${secretCount} ${secretCount === 1 ? "secret" : "secrets"}, will be copied in plain text.`}
      loading={busy}
      loadingLabel="Copying variables"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => void copy()}
            disabled={summary.count === 0 || (production && !confirmed)}
          >
            Copy to clipboard
          </Button>
        </>
      }
    >
      <div className="stack">
        <Alert variant="danger">
          Keymint tries to clear the clipboard after 30 seconds, but clipboard history
          (Windows Win+V, clipboard managers, synced clipboards) may keep a copy. Paste it
          straight into its destination.
        </Alert>
        {summary.skipped.length > 0 && (
          <Alert>
            These variables were left out because their name or value cannot be written
            safely for a shell (names may only use letters, digits and <code>_</code>). Copy
            them individually: {summary.skipped.join(", ")}
          </Alert>
        )}
        {summary.expandable.length > 0 && (
          <Alert>
            Next.js and Vite expand <code>$NAME</code> even inside quotes. Check these
            values after pasting, and write <code>\$</code> where a literal dollar sign is
            needed: {summary.expandable.join(", ")}
          </Alert>
        )}
        {production && (
          <label className="env-confirm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>I understand this copies {environment.name} secrets to the clipboard.</span>
          </label>
        )}
      </div>
    </Modal>
  );
}
