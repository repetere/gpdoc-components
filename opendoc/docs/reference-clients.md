# OpenDoc public reference clients

This repository publishes the portable OpenDoc reference foundation and independently implemented MIT clients. It also includes the actual shared MIT GPEditor rich editing component, separately installable from the reference clients; and the availability of an API is not a claim of graphical editor parity or production security certification.

| Public component | Capability | Explicit boundary |
| --- | --- | --- |
| OpenDoc REST reference | Tenant-authorized Markdown documents, conditional revision writes, deployment-profile contract | Authentication and storage adapters are operator-selected. Demo is volatile, loopback-only and synthetic. |
| OpenDoc browser web application | Markdown source editor, revision and separate Yjs live-document interfaces | Browser-session authentication; no rich-text editor engine or browser extension bundled. |
| OpenDoc VS Code reference extension | Native Markdown tabs, listing/create/open/save, conflict comparison, explicit reviewed baseline selection | Native VS Code editing and built-in Markdown preview only; no bundled WYSIWYG/Editor-Split engine, desktop OIDC or live collaboration. |
| OpenDoc terminal reference client | Native terminal Edit/Split/Preview, Nano/Vim keymaps, transient rich browser editor, offline file conversions, conditional REST saves and private drafts | No managed review persistence, live collaboration or GPDoc-hosted account operations. |
| GPEditor React WYSIWYG component | Actual shared Markdown rich editor, local source and preview demo | Separately installable library; host supplies storage, auth, branding, optional preview renderers and integration UI. [Build and install](../../gpeditor/README.md). |
| Extension-origin REST interoperability | Exact, opt-in Chromium/Safari extension-origin allowlist | Server compatibility only; no browser extension, signing, identity enrollment or browser permission automation. |

## Start a synthetic local reference

Node.js 22+ is required. From the repository root:

```sh
npm ci --prefix opendoc --ignore-scripts
npm run demo --prefix opendoc
```

Copy the displayed temporary access token from that local terminal into the client prompt. Never commit it, put it into a URL, or upload sensitive documents. This reference process loses its data when stopped.

## Install the public clients

### VS Code

```sh
npm run package:vsix --prefix opendoc/vscode-extension
code --install-extension opendoc/vscode-extension/dist/opendoc-0.1.0.vsix
```

The original Node-standard-library packager creates a deterministic unsigned local VSIX with no external signing/packaging tool. The separately installed desktop application is subject to its own license; no application or signing binaries are included. Open the **OpenDoc** activity-bar view and select **Connect**, explicitly supply the trusted service origin and bearer access token. See [reference extension details](../vscode-extension/README.md). The package identity is `repetere.opendoc`; do not install over another variant with that identity unless intending to replace it.

### Terminal

```sh
npm ci --prefix gpeditor --ignore-scripts
npm ci --prefix opendoc/terminal-editor --ignore-scripts
npm run package --prefix opendoc/terminal-editor
npm install -g ./opendoc/terminal-editor/gpdoc-opendoc-terminal-0.3.0.tgz
opendoc-terminal --url http://127.0.0.1:8787 --allow-loopback-http
```

For corporate or other remote use, explicitly select a trusted HTTPS origin instead of the loopback demo. Node.js 22+ is required; runtime dependencies, native engine and browser assets are bundled with their notices. See [terminal details](../terminal-editor/README.md). The package and command identify this particular reference variant; replace another variant knowingly rather than expecting side-by-side behavior.

## Integrate your own public client

Use an operator-approved deployment independently of the client source or document content. No deployment-specific origin, organization branding, token, identity provider, signing key, or configuration is embedded in these packages. Runtime endpoint selection is explicit. The client adapter implementations demonstrate the REST protocol: [VS Code network adapter](../vscode-extension/src/client.cjs) and [terminal network adapter](../terminal-editor/src/client.mjs). They are examples, not a supported cross-platform SDK.

1. Validate an explicitly trusted canonical HTTPS origin. The literal loopback HTTP exception is for a local test only. Never send credentials to redirects or a document-supplied destination.
2. Fetch `GET /api/v1/capabilities` without bearer credentials and require API version `1`, tenant-role authorization, conditional writes.
3. With the operator-supplied bearer **access** token, `GET /api/v1/session` binds the principal, tenant and role. Recheck identity before and after operations as appropriate; the server remains authoritative. A token is not an ID token, profile signature, browser cookie or proof of a client identity.
4. Use `GET /api/v1/documents` to list, `POST /api/v1/documents` to create, and `GET /api/v1/documents/{id}` to open. Record the returned strong ETag with the local revision.
5. For a write, send `PUT /api/v1/documents/{id}` with the exact `If-Match` header and local Markdown/title. On 412/conflict or uncertain response, preserve the local draft, inspect current server state, reconcile explicitly and use the reviewed ETag. Never silently retry an uncertain or stale write. The server enforces current tenant/role and atomic revision comparison.
6. Installed browser clients which emit their own origin require an exact opt-in `allowedExtensionOrigins` entry in the bearer REST handler. Reject opaque/wildcard/unlisted origins; this is not an authentication mechanism or a credentialed CORS flow. The temporary local demo accepts a JSON-array environment setting as documented in the [server README](../README.md#opt-in-browser-extension-rest-access). Do not embed a deployment-specific extension ID into the repository.

The REST document authority is distinct from the public Yjs live-document interface. A REST revision is not a live Yjs update, and a client must not mix the two authorities. See [design](design.md) and [specifications](specs.md).

## Build, license and verify

The repository and new reference client source carry the root MIT license. The VSIX has no runtime npm dependencies; the native CLI bundles its MIT and compatible third-party runtime dependencies with notices. Both include their LICENSE files. The public foundation lockfile declares MIT/ISC dependencies; its existing browser bundle contains third-party notices under `web/dist/THIRD-PARTY-NOTICES.txt`. The optional VS Code test harness has open-source dependencies including dual-licensed JSZip (MIT option); its separately downloaded VS Code application binary is not a bundled or redistributable part of these clients. The terminal editor chosen by an operator is also separate. A dependency license inventory is not legal or organizational approval, and deployment policy remains the operator's responsibility.

From the repository root:

```sh
npm ci --prefix opendoc --ignore-scripts
npm test --prefix opendoc
npm ci --prefix gpeditor --ignore-scripts
npm ci --prefix opendoc/terminal-editor --ignore-scripts
npm run build --prefix opendoc/terminal-editor
npm run build:web --prefix opendoc/terminal-editor
npm test --prefix opendoc/terminal-editor
npm run test:pty --prefix opendoc/terminal-editor
npm test --prefix opendoc/vscode-extension
npm run package:vsix --prefix opendoc/vscode-extension
npm pack ./opendoc/terminal-editor --ignore-scripts
```

The cross-client test uses the actual public adapters against a local reference server to demonstrate that stale writes do not replace newer content, that explicit re-review enables a subsequent revision, and that extension origins are independently allowlisted. Optional native VS Code tests install the unsigned VSIX through the actual VS Code CLI in a disposable profile and exercise the packaged client; on Linux this needs an X server. No release process publishes to a marketplace or package registry.
