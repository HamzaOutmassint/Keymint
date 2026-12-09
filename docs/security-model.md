# Security model

This page explains what Keymint is designed to protect, how it does it, and where its protection ends. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

> [!WARNING]
> Keymint has not been independently audited. Treat it as beta software.

## Goals

During normal operation, the server never receives:

- your Master Password or Recovery Key;
- your Vault Key;
- backup passphrases;
- search terms;
- the decrypted contents of any vault record.

The server stores only encrypted wrappers and encrypted record envelopes, with enough unencrypted metadata to route, sync, and validate them.

The Master Password is never part of a V2 request. This describes the current protocol (Vault Protocol V2). Do not claim retroactive zero knowledge for older V1 data or backups: legacy V1 encrypted backups, which Keymint can still import, may contain plaintext metadata or password-verifier material.

## What Keymint protects against

- **Database theft.** Vault contents are encrypted with a key the server never holds.
- **Stolen backups** that are protected with a strong passphrase or the Recovery Key.
- **Cross-account access.** Ownership comes from the session, and database relations enforce it as well.
- **Tampering with ciphertext or metadata.** AES-GCM authenticates both the ciphertext and the canonical protected header.
- **Request forgery.** State-changing requests must come from the exact app origin.
- **Network attackers**, as long as HTTPS is configured correctly.
- **Accidental server-side plaintext handling.** There is no API that accepts plaintext vault data.

## What Keymint does not protect against

- **A compromised server or build pipeline.** The server delivers the JavaScript that runs in your browser. If the server, a dependency, or a CDN is compromised, it can serve code that captures your secrets as you type them. Browser-side encryption only helps if the code you receive is the code you expect.
- **A compromised device.** Malware, malicious browser extensions, keyloggers, and screen capture are out of scope.
- **Weak or reused passwords.** Encrypted wrappers and passphrase-protected backups can be attacked offline. Their strength depends on your Master Password or passphrase.
- **Secrets copied before a change.** Changing your Master Password does not invalidate old copies of the wrapper or old backups. Use Vault Key rotation if you think the Vault Key itself was exposed.
- **Losing both your Master Password and your Recovery Key.** The vault cannot be recovered.
- **Metadata analysis.** The server can see record counts, sizes, timestamps, revisions, and access patterns.
- **The operator.** Whoever runs the server controls accounts, logs, and backups, although not the vault contents.

## Cryptography

| Purpose | Construction |
|---|---|
| Login password storage (server) | Argon2id: 64 MiB memory, 3 iterations, 1 lane, 32-byte output |
| Master Password and backup passphrase key derivation | Argon2id v1.3 with the same parameters, a 16-byte random salt, and UTF-8 NFC input |
| Recovery key derivation | HKDF-SHA-256, bound to purpose and vault |
| Vault Key and Recovery Key | 256 random bits from the browser's cryptographically secure random number generator. The Recovery Key includes a checksum. |
| Encryption of wrappers, records, and backups | AES-256-GCM, with a fresh 96-bit nonce for every encryption and a 128-bit tag |
| Authenticated metadata | RFC 8785 canonical JSON, used as additional authenticated data |

The Argon2id parameters are part of a versioned profile. Changing them requires a protocol migration.

### Limits

| Item | Limit |
|---|---|
| Plaintext of one record | 64 KiB |
| Environment project | One record (64 KiB): up to 20 environments, 500 variables per environment |
| Records per vault, tombstones included | 2,500 |
| Backup file | 96 MiB file, 64 MiB decrypted archive, 10,000 records |
| CSV import | 4 MB, 500 credentials |

## Account security controls

- Registration is closed by default, and new accounts must verify their email address.
- TOTP secrets and recovery codes are encrypted at rest. Each accepted sign-in TOTP code can only be used once. The setup URI is shown for a new enrollment; the active seed cannot be retrieved.
- Passkeys require user verification. Removing a passkey requires the login password.
- When two-factor authentication is on, replacing or turning off the authenticator, regenerating recovery codes, and adding a passkey also need a current authenticator code or an unused recovery code. The code is checked after the password, so a mistyped password does not use it up.
- Changing the Master Password, rotating the Vault Key, and exporting the vault need the current Master Password, checked locally against the stored master wrapper. Knowing the login password of an unlocked browser is not enough.
- Changing or removing a factor signs out other sessions and trusted devices. Changing the login password also invalidates pending password-reset links and sends an email.
- Password confirmations are rate-limited to 5 attempts per 5 minutes per account, on Keymint's routes and on Better Auth's password-checking routes (`/change-password`, `/two-factor/disable`, `/two-factor/generate-backup-codes`). Second-factor confirmations have their own limit of 5 attempts per 5 minutes.
- Sign-ins, sign-outs and security changes are written to the activity log by the server. The browser cannot add those entries.
- Email change tokens are single-use, expire after one hour, and are stored only as SHA-256 hashes.
- Forwarded client IP addresses are ignored unless `TRUSTED_PROXY_CIDRS` is set. Stored IP addresses are reduced to coarse ranges.

## Best-effort protections

Some protections depend on the browser and the operating system, and cannot be guaranteed:

- **Clipboard clearing.** Keymint tries to clear a copied password after 30 seconds, but the operating system or a clipboard manager may keep a copy.
- **Memory erasure.** JavaScript cannot guarantee that keys are erased from memory. The worker is terminated on lock to limit exposure.
- **CSV exports** are plaintext by design. Prefer encrypted `.kmvault` backups. CSV leaves out third-party recovery codes and environment projects.

## Third-party recovery codes

Recovery codes for other services are stored in an optional `recoveryCodes` field inside the encrypted credential payload. They are covered by the same AES-GCM record encryption, sync, backup, and rotation as every other credential field. The server cannot tell whether a credential has codes, except through the record size.

- The `.txt` file or pasted text is parsed in the browser. Only the encrypted record is uploaded.
- Records are strictly validated. A set holds 1 to 64 unique codes of up to 128 characters, without control characters. When a credential has no codes, the field is left out entirely, so records written before this feature are unchanged.
- The activity log records only that codes were viewed (`RECOVERY_CODES_VIEWED`) or copied (`RECOVERY_CODE_COPIED`), never the codes themselves.
- Copied codes use the same best-effort 30-second clipboard clearing as passwords.

## Environment variable projects

Each project is one `envProject` record, encrypted like every other record. Its name, notes, environments, variable names, and values are all inside the ciphertext. Marking a variable as not secret only changes whether the value is masked on screen; it is encrypted either way.

What the server can see:

- that a record is an `envProject`, because the record type is part of the authenticated header, so it can count your projects;
- each record's size, revision, and timestamps, which reveal roughly how large a project is and when it changed;
- activity events such as `ENV_VALUE_REVEALED`, which have fixed descriptions and never contain a project name, key, or value.

It cannot see which project you opened: the selection is kept in the URL fragment, which is never sent to the server.

In the browser:

- **Masked values are not in the page.** A hidden value is rendered as eight fixed dots, so neither the value nor its length is in the DOM. Editing a secret starts with the value hidden, and showing it is logged.
- **Revealed values hide themselves** after 30 seconds, when the tab is hidden, when you switch environment or project, and when the vault locks. Printing hides them too.
- **Fields opt out of autofill and writing tools.** They are plain text fields, never password fields, and carry the attributes that tell browsers, password managers, grammar checkers, and translators to ignore them. Mobile keyboards may still learn what you type.
- **Imports stay local.** A `.env` file or pasted text, up to 128 KiB, is parsed in the browser. Files must be valid UTF-8, so a damaged file is rejected instead of silently changing a secret. Rejected lines are reported by line number only, never by content. Variables are never expanded.
- **"Copy as .env" writes to the clipboard only.** There is no plaintext download. The output never uses backticks and never puts `$`, a backtick, or a backslash inside double quotes, and it only writes names made of letters, digits and `_`, so sourcing it in a shell cannot run a command. Variables whose name or value cannot be written safely are left out and listed for copying one at a time. A `.env` imported from someone else can still set variables that shells and loaders act on, such as `NODE_OPTIONS` or `LD_PRELOAD`; check unfamiliar keys before sourcing. Copying a production-like environment needs an extra confirmation. Clipboard clearing is best-effort, and clipboard history may keep a copy.

Reveal and copy events are logged at most once per project per minute, because the event endpoint accepts 10 events a minute. The browser reports these events, so treat them as an advisory record: a modified client could skip them.

## Known limitations and future work

- No independent cryptographic or security audit has been done yet.
- Encrypted tombstones are never purged automatically, and they count toward the record limit.
- The web app has no mechanism, such as a browser extension or signed releases, to check that the served JavaScript matches the published source.

Contributions in these areas are especially welcome. Please open an issue to discuss your approach first.
