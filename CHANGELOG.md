# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- First public release of the Keymint source code.
- End-to-end encrypted vault (Vault Protocol V2), with browser-side encryption in a dedicated Web Worker.
- Account security: email verification, TOTP with recovery codes, passkeys, trusted devices, session management, and two-step email changes.
- Recovery Key, Master Password change, and resumable Vault Key rotation.
- Encrypted `.kmvault` backups, plus CSV import and export.
- Folders, favourites, local search, a password generator, and an activity log.
- Third-party 2FA recovery codes on credentials. You can upload or paste a service's `.txt` file, which is parsed in the browser with an editable preview. Codes are stored inside the encrypted credential, can be marked as used, show a remaining-count badge, and produce `RECOVERY_CODES_VIEWED` and `RECOVERY_CODE_COPIED` activity events. They are included in `.kmvault` backups but not in CSV. Requires the `20261117120000_recovery_code_activity` migration. Reload open tabs after upgrading: an older build cannot read credentials that hold codes.
- Environment variable projects on a new **Projects** page. Each project is one encrypted `envProject` record with Development, Preview, and Production environments (up to 20) and up to 500 variables each. Values are masked by default and hide again after 30 seconds. A `.env` file or pasted text is parsed in the browser, and an environment can be copied to the clipboard as shell-safe `.env` text. Projects are included in `.kmvault` backups but not in CSV, and search matches names and keys but never values. New activity events: `ENV_PROJECT_CREATED`, `ENV_PROJECT_UPDATED`, `ENV_PROJECT_DELETED`, `ENV_VALUE_REVEALED`, `ENV_VALUE_COPIED`, `ENV_FILE_COPIED`, and `ENV_FILE_IMPORTED`. Requires the `20261208120000_env_project_activity` migration. Reload open tabs after upgrading: an older build cannot read a vault that contains projects. Do not roll the server back to an earlier release once projects exist, because it rejects their records during sync.
- An optional note on each environment variable, set in **Add variable** or **Edit**, to record what the variable is for. Notes are stored inside the encrypted project, shown under the variable name, included in search, and kept when an `.env` import updates or replaces the value. A variable without a note is stored exactly as before. Reload open tabs after upgrading: an older build cannot read a project that has notes.

### Fixed

- Vault Key rotation and record upgrades now split batches by size as well as count, so 100 large records can no longer exceed the 8 MiB request limit.
- Vault Key rotation on a vault with more than 500 records (tombstones included) left a vault that could never load again, because every record shared one sync sequence and a sync page cannot split a sequence. The commit now assigns sequences in groups of at most 100 records.
- A record that cannot be decrypted no longer makes the whole vault fail to unlock. Such records are hidden, a warning explains what happened, and they can be removed. Key rotation is refused until they are.
- A failed request to turn off two-factor authentication or replace recovery codes, for example with a wrong password, no longer signs out other devices, deletes pending password-reset links, or sends a security email. Turning off two-factor authentication no longer signs out the device that did it.
- **Settings → Signed-in devices** always shows **Sign out other devices**. When the device list needs a recent sign-in, the page asks for the login password instead of showing an empty list.
- Importing a CSV with **Replace existing items** keeps a credential's 2FA recovery codes, last-viewed time, and folder, and changes the password date only when the password changed.
- **Copy as .env** leaves out variables whose names contain `.` or `-`, which a shell would run as a command, and lists them for copying one at a time.
- The `.env` import preview's **Secret** setting now applies when overwriting an existing variable.
- Replacing an environment from an import, or deleting an environment, is refused when another tab added variables the user did not see.
- A value shown with **Show current value** in the variable editor hides again after 30 seconds or when the tab is hidden, unless it is being edited.
- Changing the Master Password, rotating the Vault Key, and exporting the vault (CSV or encrypted) now ask for the current Master Password. Before, someone at an unlocked browser who knew only the login password could do all three.
- With two-factor authentication on, replacing or turning off the authenticator, regenerating recovery codes, and adding a passkey now need a current authenticator code or an unused recovery code, as well as the login password.
- Better Auth's password-checking routes (`/change-password`, `/two-factor/disable`, `/two-factor/get-totp-uri`, `/two-factor/generate-backup-codes`) now share the per-account limit of 5 attempts per 5 minutes that Keymint's own routes use.
- Changing the login password now sends a security email and invalidates pending password-reset links.
- **Settings → Signed-in devices** now loads whenever the page opens. It no longer needs a sign-in from the last 5 minutes, so the list no longer disappears after a while. A device signed out from the list disappears from it straight away. Each device shows when it was last active, with the time, and Linux and iOS devices are named correctly (iPhones were shown as macOS, here and in the activity log). The list no longer sends session tokens to the browser.
- Sign-ins, sign-outs and security changes are logged by the server. The browser can no longer add `LOGIN` or `LOGOUT` entries, and security changes are no longer logged twice.
