"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Alert, Button, Modal } from "@/components/ui";
import { useVaultData, useVaultMutations } from "./data";

/**
 * Shows when some stored records could not be decrypted. They are hidden from
 * the vault; the user can delete them so rotation and backups work again.
 */
export function UnreadableRecordsAlert() {
  const vault = useVaultData();
  const mutations = useVaultMutations();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const unreadable = vault.data?.unreadable ?? [];
  if (!unreadable.length) return null;
  const count = unreadable.length === 1 ? "1 item" : `${unreadable.length} items`;

  async function remove() {
    setBusy(true);
    try {
      await mutations.removeUnreadable(unreadable);
      toast.success(`Removed ${count} that could not be opened`);
      setConfirming(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The damaged items could not be removed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="unreadable-records-alert">
      <Alert variant="danger">
        <div className="unreadable-records-body">
          <p>
            <strong>{count} in your vault could not be decrypted and {unreadable.length === 1 ? "is" : "are"} hidden.</strong>{" "}
            This happens when stored data is damaged or was changed by someone without your Vault Key. Your other items
            are not affected. If you did not expect this, sign out other devices in Settings and change your login
            password.
          </p>
          <Button variant="danger" onClick={() => setConfirming(true)}>Remove damaged items</Button>
        </div>
      </Alert>
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${count}?`}
        description="These items cannot be opened with your Vault Key, so their contents are already unrecoverable from this vault."
        loading={busy}
        loadingLabel="Removing damaged items"
        footer={
          <>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()}>Remove</Button>
          </>
        }
      >
        <p className="danger-copy">
          If one of them was a real item, restore it from an encrypted backup after removing the damaged copy.
        </p>
      </Modal>
    </div>
  );
}
