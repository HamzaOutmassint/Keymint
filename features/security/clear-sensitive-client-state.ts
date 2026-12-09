"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useVaultStore } from "@/features/vault/store";
import { vaultCryptoClient } from "@/features/vault/crypto-client";
import { resetActivityThrottle } from "@/features/activity/log-client";

export async function clearSensitiveClientState(queryClient: QueryClient) {
  vaultCryptoClient.lock();
  useVaultStore.getState().lock();
  useVaultStore.getState().setCreateOpen(false);
  resetActivityThrottle();
  await queryClient.cancelQueries().catch(() => undefined);
  queryClient.clear();
}
