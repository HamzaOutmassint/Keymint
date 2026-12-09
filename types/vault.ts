import type { EnvEnvironmentV1, RecoveryCodeSetV1 } from "@/lib/vault-crypto";

export type Category = {
  id: string;
  name: string;
  color: string;
  icon: string;
  /** Older category records omit this field and are treated as unpinned. */
  pinned?: boolean;
  updatedAt: string;
  _count: { credentials: number };
};
export type Credential = {
  id: string;
  name: string;
  username: string;
  email?: string | null;
  website?: string | null;
  /** Present only in unlocked, decrypted client memory. Never serialized by a server credential API. */
  password: string;
  notes?: string | null;
  categoryId?: string | null;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  passwordUpdatedAt: string;
  lastViewed?: string | null;
  /** Third-party 2FA recovery codes; decrypted client memory only, like `password`. */
  recoveryCodes?: RecoveryCodeSetV1 | null;
  category?: Pick<Category, "id" | "name" | "color" | "icon"> | null;
};
/** A project's environment variables. Values exist only in unlocked, decrypted client memory. */
export type EnvProject = {
  id: string;
  name: string;
  notes: string;
  favorite: boolean;
  environments: EnvEnvironmentV1[];
  variableCount: number;
  createdAt: string;
  updatedAt: string;
};
export type Activity = {
  id: string;
  timestamp: string;
  device: string;
  browser: string;
  os: string;
  ip: string;
  action: string;
  description: string;
};
