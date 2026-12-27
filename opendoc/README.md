# OpenDoc foundation

An original, MIT-licensed foundation for portable document services in `gpdoc-components`.

**v0.9 is an experimental foundation, not a production collaborative editor.** It implements a text-document API, tenant/role boundaries, revision checks, signed deployment profiles, PostgreSQL storage, strict access-token validation, authenticated Yjs collaboration rooms, browser OIDC login, server-owned account mappings, optional shared authentication state, a REST text editor, and an opt-in live text editor with authoritative Yjs documents, automatic short-lived ticket renewal, bounded reconnect, and opt-in shared-primary live synchronization. It does not include the full GPDoc application. The actual shared [GPEditor WYSIWYG component](../gpeditor/README.md) is separately installable under MIT, and the actual native terminal editor engine is included in the MIT OpenDoc CLI. The standalone VS Code reference extension remains source-oriented.

[OpenDoc overview](https://repetere.github.io/gpdoc-components/opendoc/) · [API design](docs/design.md) · [Deployment references](docs/deployment.md) · [Profile contract](docs/profile.md) · [PostgreSQL](docs/postgres.md) · [Authentication](docs/authentication.md) · [Collaboration](docs/collaboration.md) · [Browser login](docs/browser-login.md) · [Accounts](docs/accounts.md) · [Shared sessions](docs/shared-sessions.md) · [REST editor](docs/web-client.md) · [Live documents](docs/live-documents.md) · [Live editor](docs/live-editor.md) · [Shared live synchronization](docs/shared-collaboration.md) · [Guarded live storage](docs/guarded-live-storage.md)

## Public reference clients

The MIT-licensed [reference client guide](docs/reference-clients.md) explains local install/build, capability boundaries and deployment configuration.

| Client | Implementation | Install / setup |
| --- | --- | --- |
| REST browser editor | Authenticated source text, revision-checked saves, compare on conflict | [Synthetic local editor](docs/web-client.md#opt-in-synthetic-local-editor) |
| Live browser editor | Experimental separate Yjs document authority | [Live editor](docs/live-editor.md) |
| VS Code | Native Markdown editor tabs, compare and explicit reviewed baseline | [Build local VSIX](vscode-extension/README.md) |
| Terminal | Native Edit/Split/Preview, rich local browser editor, file operations, conditional saves and retained drafts | [Build local tarball](terminal-editor/README.md) |

The VS Code and terminal clients connect to the bearer REST contract only; neither implements browser OIDC, live Yjs editing, managed signed-profile enrollment, or the GPDoc-hosted services. The terminal CLI bundles the actual native engine and public React rich editor. No Marketplace or registry publication is required. Chrome/Safari extensions and the complete proprietary GPEditor applications are not distributed in this public repository. The standalone React rich editor is available as a separate MIT package.

## Deployable server

The [deployable Node server](docs/server.md) composes PostgreSQL storage, server-owned account mappings, browser OIDC, encrypted shared sessions and live collaboration. It includes configuration checks, separate administrative commands, strict HTTP/WebSocket ingress, metadata readiness, bounded shutdown and a TLS-enabled container reference. This is still an experimental foundation; a published server package is not evidence of a validated production cloud or identity provider.

## Run locally

Requires Node.js 22 or newer. Install the pinned dependencies before running the complete test suite. The simple memory demo itself still uses only the Node standard library. The access-token adapter uses `jose`, collaboration uses `ws` and `yjs`, browser login uses `openid-client`, and PostgreSQL integration tests use `pg`. The isolated identity-provider fixture uses `oidc-provider` only as a development/test dependency. See [dependency boundaries](docs/dependencies.md).

```sh
git clone https://github.com/repetere/gpdoc-components.git
cd gpdoc-components/opendoc
npm ci --ignore-scripts
npm test
npm run demo
```

The demo listens on `http://127.0.0.1:8787` and prints a random, temporary bearer token. In a second terminal, set `TOKEN` to that value. Do not put tokens in URLs, source files or shared logs.

```sh
export TOKEN='<temporary token from the local terminal>'
curl -H "Authorization: Bearer $TOKEN" \
  http://127.0.0.1:8787/api/v1/session

curl -i -X POST http://127.0.0.1:8787/api/v1/documents \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"id":"hello","title":"Hello OpenDoc","content":"# Hello\nA local document.\n"}'

curl -i -H "Authorization: Bearer $TOKEN" \
  http://127.0.0.1:8787/api/v1/documents/hello

curl -i -X PUT http://127.0.0.1:8787/api/v1/documents/hello \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H 'If-Match: "1"' \
  --data '{"title":"Hello OpenDoc","content":"# Updated\n"}'
```

The update returns ETag `"2"`. Reusing `"1"` returns `412`; read the current version and reconcile. Repeating a create returns `409`. There is no automatic mutation retry or offline queue. Stop the demo with Ctrl-C. **All documents and the token disappear on restart.** Use synthetic documents, not valuable or sensitive data.

`PORT=8788 npm run demo` changes the port. The demo cannot bind to a public interface. Do not expose it through a proxy or tunnel. It is not intended for untrusted users and has no production abuse protection.

## What works

- Standard `Request`/`Response` document API with injected authentication and storage ports.
- Server-owned tenant isolation, owner/editor writes and viewer/commenter reads.
- Text-preserving create, list, read and atomic conditional replacement in a bounded single-process memory store.
- PostgreSQL document storage with explicit versioned schema initialization, durable revisions, transactional quotas and cross-connection conditional writes. See [database setup and real integration tests](docs/postgres.md).
- Strict RS256 `at+jwt` access-token validation against operator-pinned local JWKS, with issuer/audience/time checks and a separate trusted membership resolver. See [authentication boundaries](docs/authentication.md).
- Experimental authenticated WebSocket/Yjs rooms with server-owned tenant/role checks, commit-before-broadcast PostgreSQL snapshots, reconnect/replay and revocation checks. See [protocol, setup and limitations](docs/collaboration.md).
- Browser authorization-code login with PKCE, state/nonce checks, opaque HttpOnly sessions, CSRF protection and room-bound WebSocket tickets. See [browser-login scope and setup](docs/browser-login.md).
- Explicit PostgreSQL identity-to-principal bindings and tenant memberships, with administrative provisioning and no automatic email linking or account enrollment. See [account mapping](docs/accounts.md).
- Optional authenticated-encrypted PostgreSQL state for shared login transactions, sessions and collaboration tickets. See [shared-session constraints and setup](docs/shared-sessions.md).
- An authenticated plain-text/Markdown web editor with document lists, explicit saves, dirty-state guards and revision-conflict review. See [web client and opt-in synthetic demo](docs/web-client.md). This original mode still uses REST revisions. A separate, explicit live mode uses Yjs as its only editable source of truth.
- An opt-in authenticated live text editor with a separate collaborative document collection, concurrent Y.Text editing, explicit persisted-update acknowledgements, retained in-memory reconnect state and PostgreSQL storage. Live documents reject snapshot replacement; REST documents are never silently converted or dual-written. See [live document authority](docs/live-documents.md) and [live editor](docs/live-editor.md).
- Optional live-write membership checks held through the PostgreSQL commit, and a fresh guarded live schema with durable integrity checkpoints and persistent namespace quarantine. These are explicit host options, not upgrades to the memory demo or existing schema. See [guarded live storage](docs/guarded-live-storage.md).
- Exact origin allowlist, authentication independent of CORS, bounded JSON input and sanitized failures.
- Real local HTTP adapter and randomly generated development credentials.
- Closed-schema deployment profile validation and Ed25519 compact-JWS verification with administrator-supplied public keys, deployment binding, expiration and a caller-managed generation floor.

The API never renders document HTML, executes document instructions or fetches linked content. Profiles are metadata, not credentials or permission grants. The profile verifier is a standalone library; the demo does not consume a profile or implement client enrollment.

The default demo remains memory-only with a temporary token. It does not automatically connect to PostgreSQL, create schemas, fetch identity keys or sign anyone in. The adapters, including browser login and the separate collaboration listener, are explicit imports for a host application; they do not turn the default demo into a production server.

## Integration ports

```js
import { createOpenDocHandler } from './src/api.mjs';
import { MemoryDocumentStore } from './src/memory-store.mjs';

const handle = createOpenDocHandler({
  store: new MemoryDocumentStore(),
  authenticate: async request => {
    // Replace with server-side token verification and trusted membership lookup.
    // Returning null denies access. Never trust request JSON or profile roles.
    return null;
  },
  allowedOrigins: ['https://editor.example.test']
});
```

The authenticator returns `{ principalId, tenantId, role }` only after verification. Principal/document IDs must match `[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}`. Tenant IDs match the profile contract: `[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}`. Map an external issuer/subject to a stable internal principal ID instead of treating arbitrary provider subjects as these IDs. Every member currently has a role for the entire active tenant, not a per-document ACL. The `commenter` role is read-only until a separate comment API exists.

### Opt-in browser-extension REST access

When an installed extension sends its own origin, configure the bearer-token
REST handler with a separate, exact allowlist such as
`allowedExtensionOrigins: ['chrome-extension://abcdefghijklmnopabcdefghijklmnop']`.
Use the actual installed extension ID, not this example. Chromium-based Edge
uses the same scheme and ID grammar. The handler also accepts canonical
`safari-web-extension://<lowercase UUID>` entries when Safari emits that exact
origin. These are literal origins, without paths, ports, trailing slashes,
opaque `null`, or wildcard entries. Normal web origins continue to use
`allowedOrigins`. Both allowlists default to empty.

Configure these entries only on a host using an appropriate bearer authenticator,
not the cookie-based browser sign-in routes. CORS does not authorize a token,
tenant, role, or write, and no credentialed CORS is enabled. The origin is not
proof of an installed extension's identity. Do not rewrite the browser's Origin
header; if a browser sends an opaque origin, it remains denied.

For the disposable loopback-only development server, set the JSON array of
approved synthetic extension origins before start:

```sh
OPENDOC_ALLOWED_EXTENSION_ORIGINS='["chrome-extension://abcdefghijklmnopabcdefghijklmnop"]' npm run demo
```

This does not change the production OIDC host or provide enterprise
extension enrollment. Configure and test your deployment-specific extension
identities, bearer authenticator, and secure host separately.

Store adapters implement `list(tenantId)`, `get(tenantId, id)`, `create(tenantId, input)` and `replace(tenantId, id, expectedRevision, input)`. They must scope every query to the tenant and perform the revision comparison and write atomically. `get` returns `null` for missing documents; conflicts use `StoreError` from `src/memory-store.mjs`. Reference store bounds are 100 documents per tenant, 1,000 documents total and 16 MiB of combined ID/title/content bytes. These are evaluation bounds, not production quotas or complete process-memory limits.

See [the design](docs/design.md) for routes, statuses and decisions, and [specs](docs/specs.md) for test traceability. Source imports are supported directly. The package is marked `private` only to prevent accidental npm publication; its original code is covered by the root MIT license.

## Try the authenticated editor

After installing dependencies, run this separate opt-in fixture from `opendoc/`:

```sh
OPENDOC_SYNTHETIC_EDITOR=1 npm run demo:editor
```

Open the printed loopback URL on the same computer. Choose a synthetic account and approve local test consent. Create/edit/save REST documents, or open the same REST document in two tabs to try conflict review. To try live collaboration, open the separate live sample in both tabs or create a new live document. Live changes use Yjs and are marked persisted only after a server acknowledgement. See [live editor behavior and limits](docs/live-editor.md). Both the identity provider and documents are ephemeral; never enter real credentials or proxy the fixture publicly. This demo does not start PostgreSQL. For explicit database-backed composition, read [web-client setup](docs/web-client.md).

## What remains

- Production Ping/Entra/Google interoperability, deployment-specific issuer/client registration and key rotation/revocation tests, federated logout, production session/key operations and membership administration UI. Browser login is tested against an isolated standards-based provider; this is not certification of every provider or deployment. The separate bearer adapter still requires its strict RFC 9068-style token profile.
- Production PostgreSQL operations and upgrades, document ACL management, object-storage adapters and backup/restore validation.
- Document-specific sharing, public-link policy, audit export, event-driven collaboration scaling and deliberate import/export between REST and live documents. Each format has a separate authority; there is no automatic synchronization or conversion.
- Durable browser offline recovery (pending text currently remains only in the open tab), rich-text editing, configurable branding and rebrandable extension clients with managed enrollment. Generic REST reference clients are available, but managed deployment enrollment remains planned. See the [offline recovery requirements](docs/offline-recovery.md).
- Executable cloud infrastructure and provider integration tests.
- Air-gap bundle with a complete deployment SBOM/license inventory, blocked-egress tests and offline operational validation.

AWS, GCP, Azure and open-source Kubernetes are **reference targets**, not deployed implementations. Read the [configuration and acceptance checklist](docs/deployment.md). No cloud account, paid resource or third-party identity application is created by this repository.

## Operator-controlled configuration

Use only generic examples in this repository. The deployment operator supplies actual service origins, identity-provider settings, trusted public keys, token secrets, organization labels/branding and local output paths from a controlled environment outside source control. Never commit real credentials or deployment-specific profile/brand data. The [signed profile contract](docs/profile.md) describes configuration metadata and external trust anchors, not automatic enrollment or permission grants. Reference VS Code and terminal clients accept explicit endpoints and separately obtained bearer access tokens; neither automatically consumes signed profiles. The exact extension-origin allowlist above is an optional REST integration for independently implemented browser extensions, not a released extension or enterprise enrollment flow. CORS remains independent of authentication and authorization.

## License and contribution boundary

The repository's [MIT license](../LICENSE) covers this new OpenDoc code. This does not grant rights to unrelated applications, third-party services, logos or trademarks. Existing [brand reservations](../assets/NOTICE.md) still apply. Contribute original code or code with verified compatible licenses and provenance. Do not copy proprietary applications or organization-specific configuration into this public repository.

Security issues should be reported privately to the contact in the [repository README](../README.md#privacy-and-support), without attaching credentials or real documents to public issues. This reference has tests but has not undergone an external security audit.
