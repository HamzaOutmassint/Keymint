import { z } from "zod";
import {
  ENV_KEY_PATTERN,
  MAX_ENV_ENVIRONMENT_NAME_LENGTH,
  MAX_ENV_PROJECT_NAME_LENGTH,
  MAX_ENV_PROJECT_NOTES_LENGTH,
} from "@/lib/vault-crypto";

// The UI is stricter than the record validator: control, zero-width, and
// bidirectional characters are rejected before encryption.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

const displayName = (label: string, maximum: number) =>
  z.string()
    .trim()
    .min(1, `Enter a ${label}`)
    .max(maximum, `Use at most ${maximum} characters`)
    .refine((value) => !INVISIBLE.test(value), "Remove control or invisible characters");

export const envProjectSchema = z.object({
  name: displayName("project name", MAX_ENV_PROJECT_NAME_LENGTH),
  notes: z.string()
    .max(MAX_ENV_PROJECT_NOTES_LENGTH, `Use at most ${MAX_ENV_PROJECT_NOTES_LENGTH} characters`)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value), "Remove control characters"),
});

export const envEnvironmentNameSchema = displayName("environment name", MAX_ENV_ENVIRONMENT_NAME_LENGTH);

export const envKeySchema = z.string()
  .min(1, "Enter a variable name")
  .regex(ENV_KEY_PATTERN, "Use letters, digits, and _ . - only, starting with a letter or underscore");

/** First validation message, for showing next to a field. */
export function firstIssue(result: { success: boolean; error?: z.ZodError }): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}
