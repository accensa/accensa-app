# Security Policy

## Supported Versions

Currently only the `main` branch is supported for security updates.

## Reporting a Vulnerability

If you discover a security vulnerability in Accensa, please DO NOT report it publicly.
Instead, reach out to the maintainer via email at security@accensa.dev or via direct message in the Stellar Developer Discord.

Please allow 48 hours for a response and triage.

**Note:** The application code in this repository is currently UNAUDITED. Use it at your own risk.

## Malicious forks and untrusted branches

Several public forks of Accensa and Tollcraft repositories have carried malware
in `.vscode/tasks.json` (a `runOn: "folderOpen"` task with a hidden terminal),
`.vscode/settings.json` (`"task.allowAutomaticTasks": true`), obfuscated
`.vscode/inj` or font-named JavaScript, and a loader in
`utils/session.py` or `.github/scripts/utils/session.py` that fetches and runs
JavaScript from an Ethereum transaction. Some versions also tampered with
`.github/scripts/malware_scan.py`.

Before opening any fork or PR branch in VS Code, Cursor or another editor:

1. Inspect `.vscode/` first. If `tasks.json` contains `folderOpen` or
   `settings.json` contains `allowAutomaticTasks`, stop and report it privately
   through the contact above (do not open the folder).
2. Keep `task.allowAutomaticTasks` set to `off` in your user settings and open
   unfamiliar code in Restricted Mode.
3. Do not trust a commit because it shows a maintainer's name; these commits
   were unsigned and used real maintainer names.
4. If you already opened a suspicious fork, treat the machine as compromised:
   disconnect it, rotate GitHub tokens, SSH keys and cloud/npm credentials from
   a clean device, and move funds out of any wallet that was on it.

The repository's `.github/workflows/malware-scan.yml` runs
`.github/scripts/malware_scan.py` on every pull request and on `main`; report
scanner bypasses privately rather than in a public issue.

## Merchant Key Management

For details on the SDK signing key threat model, rotation, and storage guidance, please refer to
the [SDK Security & Key Management documentation](packages/sdk/README.md#security--key-management).

## Support Chat Encryption Threat Model

Merchant support chat encryption primitives in `apps/web/src/lib/chat/crypto.ts` derive an
AES-256-GCM key with PBKDF2-HMAC-SHA256 from merchant-held secret material (such as a deterministic
Ed25519 signature over `buildKeyDerivationChallenge(merchantAddress, salt)` produced by the
merchant's wallet signing key) and a per-session salt stored with the session transcript. Public
Stellar addresses (`G...`, `C...`, `M...`) are on-chain values and are rejected by `deriveKey`.

- **Defends against:** passive disclosure of browser storage (ciphertext, IVs, salt, and public
  wallet address) without access to the merchant's wallet signing key or secret material, and
  ciphertext/IV tampering (via AES-GCM authentication tags).
- **Does not defend against:** active XSS or a compromised browser runtime while a chat session is
  unlocked, or a compromised merchant wallet signing key. Callers integrating `deriveKey` must pass
  wallet-signed or otherwise secret material rather than a public address.
