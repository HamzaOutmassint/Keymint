/**
 * Attributes for fields that hold variable keys or values. Browsers, password
 * managers, grammar checkers, and page translators must not save, fill, or
 * send this text anywhere. Fields are plain text inputs, never
 * `type="password"`, so browsers do not offer to save them as logins.
 * Mobile keyboards may still learn typed text; that is outside the page's control.
 */
export const SENSITIVE_INPUT_PROPS = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
  translate: "no",
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
  "data-gramm": "false",
  "data-gramm_editor": "false",
  "data-enable-grammarly": "false",
} as const;

/** Masked values render as this fixed text, so their length is not revealed either. */
export const MASKED_VALUE = "••••••••";
