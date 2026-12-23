# OpenDoc for VS Code

An original, MIT-licensed companion to the [OpenDoc document-service foundation](../README.md). This early reference client uses native Markdown editing in VS Code, independently of GPDoc or GPEditor. It connects only after an explicit deployment and bearer-token prompt.

## Install locally

From the repository root with Node.js 22+ (an independently implemented Node-standard-library packager creates an unsigned deterministic VSIX; no npm dependencies or signing tools are needed to build it):

```sh
npm run package:vsix --prefix opendoc/vscode-extension
code --install-extension opendoc/vscode-extension/dist/opendoc-0.1.0.vsix
```

Or use **Extensions → … → Install from VSIX…** and choose the generated package. There is no Marketplace publishing workflow, publisher credential, telemetry, GPDoc backend, or private GPDoc code. The extension uses the MIT license; its icon is original. The local VSIX is not signed, and the separately installed VS Code host is governed by its own license. This reference extension is an alternative client; do not install it over another extension with the same identity unless intending to replace it.

## Connect and edit

Start a local reference demo from the repository root (synthetic data only):

```sh
npm ci --prefix opendoc --ignore-scripts
npm run demo --prefix opendoc
```

The server prints its temporary development token and loopback origin. Open the **OpenDoc** activity-bar view in VS Code, select **Connect**, enter the origin (for example `http://127.0.0.1:8787`), and paste the token into the masked field. For a remote deployment use an explicitly trusted HTTPS origin and a provider-issued **access** token accepted by the OpenDoc bearer REST adapter, not an ID token. The extension checks API capabilities and session identity; the server decides tenant and role. It does not implement provider login or support the current browser-cookie/OIDC-only deployment as a desktop login client.

- Browse **Documents**, click a row to open its native Markdown editor, or choose **Create Markdown Document** to create an empty document in the connected tenant.
- Edit and use VS Code **Save**. VS Code's configured auto-save can also trigger native saves; disable it if you want only manual saves. Use the built-in Markdown preview at your discretion (the extension has no own renderer and does not fetch document links).
- Viewer/commenter roles may read; only owner/editor roles may create or save. Native file-system writes are checked against the server on each operation.
- If a save conflicts or an outcome cannot be confirmed, keep the local draft. Choose **OpenDoc: Compare with Saved Revision** to inspect the latest remote document (left) and unsaved local text (right). After reviewing, use **OpenDoc: Use Reviewed Revision as Save Baseline**, explicitly confirm, reconcile the local text and save again. Accepting a reviewed baseline does not write. A newer server change can still cause another conflict. No automatic retries or unconditional replacements.
- **Disconnect** clears the token and invalidates old remote tabs. Copy any local unsaved text to a safe local file before disconnecting/reconnecting. Old tabs cannot save to another session. The client intentionally has no durable offline recovery queue or cross-account draft adoption. VS Code's own native editor backup/history behavior is controlled by VS Code settings, not this extension; use an appropriate local data-retention policy. Restarting VS Code requires reconnecting.

## Security and scope

Only exact HTTPS origins and HTTP literal loopback IP origins are accepted. No credential-bearing URLs, endpoint paths, redirects, workspace-supplied endpoint settings, or automatic reconnect are supported. Bearer tokens are masked on input and stored through VS Code SecretStorage; the extension clears its previous session credential on activation, explicit disconnect and best-effort deactivation. A crash can leave a credential in SecretStorage until the next activation. No token is included in virtual file paths or logs. The extension checks principal/tenant binding before reads and writes and refuses old-session saves; server-side authentication and authorization remain authoritative.

Native Markdown edits are sent to the separate revision-checked REST authority. This extension does **not** implement signed-profile enrollment, production desktop OAuth/OIDC login, Yjs collaboration, rich-text GPEditor, document sharing, per-document ACLs, rename/delete, revision history or offline synchronization. It is not production certification. The local reference demo's token and documents disappear when the demo exits.

## Test and build

```sh
npm ci --prefix opendoc --ignore-scripts
npm ci --prefix opendoc/vscode-extension --ignore-scripts
npm test --prefix opendoc/vscode-extension
npm run package:vsix --prefix opendoc/vscode-extension
npm run test:desktop --prefix opendoc/vscode-extension
```

The integration tests start a real temporary OpenDoc loopback server; they cover exact Markdown round trips, stale revisions and lost acknowledgments, role/identity changes, URL validation, and credential-safe redirect handling. The optional desktop smoke uses MIT test tooling to download and start a separately licensed VS Code test executable. CI first installs the actual unsigned VSIX via the VS Code CLI in an isolated profile, then runs the extension host and reference-tenant test. Neither VS Code binaries nor test tooling are distributed in this VSIX. On a headless Linux runner use `xvfb-run -a`. The [package workflow](../../.github/workflows/opendoc-vscode.yml) builds a downloadable VSIX artifact without publishing it to a Marketplace.
