# OpenDoc Terminal Editor

An independently implemented, MIT-licensed Node.js terminal client for the OpenDoc v1 revision-based Markdown API. Run an interactive document navigator, preview source text in your terminal, or open a document in your chosen installed terminal editor (Nano by default). The native terminal editor supplies keyboard navigation and editing; the OpenDoc client supplies authenticated document listing, conditional saves, and preserved conflict drafts. This is not the GPDoc terminal application and does not bundle GPEditor.

## Build and install locally

Node.js 22+ is required. No runtime npm dependencies. From a checkout of this public repository:

```sh
cd opendoc/terminal-editor
npm pack --ignore-scripts
npm install -g ./gpdoc-opendoc-terminal-0.1.0.tgz
opendoc-terminal --help
```

Alternatively run `node src/cli.mjs --help` directly. No marketplace, npm publish, or cloud deployment is needed. If global npm installs require administrator access, use a user-managed Node installation or install into a chosen user-owned prefix.

## Connect to OpenDoc

An operator must supply the intended HTTPS deployment origin and a bearer access token obtained separately. This client does not implement an OAuth login flow or signed-profile enrollment; it does not automatically use a browser cookie, discover endpoints from a Markdown document, or contact any default public service.

```sh
opendoc-terminal --url https://opendoc.example
```

Enter the token at the hidden prompt. It stays in process memory and is not placed in URLs, command lines, config files, drafts, or native editor child environments. For fully automated local testing/scripts only, a protected `OPENDOC_TOKEN` environment variable is supported; avoid entering token literals in shell history, use a restricted secret injection mechanism, and clear the environment afterward. Configure the endpoint with `--url` or `OPENDOC_URL`. API redirects are rejected and HTTPS certificate verification remains enabled.

### Try the synthetic local reference

In another terminal, from the repository:

```sh
cd opendoc
npm ci --ignore-scripts
npm run demo
```

This starts the memory-only reference on IPv4 loopback and displays a temporary development token. The server and token disappear when the demo stops. Do not use sensitive documents in this fixture.

```sh
opendoc-terminal --url http://127.0.0.1:8787 --allow-loopback-http
```

The HTTP exception is explicit and limited to the literal loopback IP addresses 127.0.0.1 or [::1].

## Editor workflow

Select from the keyboard menu or invoke commands directly:

```sh
opendoc-terminal --url "$OPENDOC_URL" list
opendoc-terminal --url "$OPENDOC_URL" new notes --title "Architecture notes"
opendoc-terminal --url "$OPENDOC_URL" view notes
opendoc-terminal --url "$OPENDOC_URL" edit notes --editor nano
# An editor with arguments, supplied as separate tokens (no shell expansion):
opendoc-terminal --url "$OPENDOC_URL" edit notes --editor code --editor-arg --wait
# Rename while editing:
opendoc-terminal --url "$OPENDOC_URL" edit notes --title "Updated title"
```

The menu provides `l` (list), `v ID` (view source), `e ID` (edit), `n ID` (new) and `q` (quit). Choose an executable using `--editor`, `VISUAL`, or `EDITOR`; separate any arguments with repeatable `--editor-arg`. Default is Nano on Unix-like systems and Notepad on Windows. Native terminal editor behavior and installed executable availability are platform-dependent; use an editor that waits for the editing session to finish.

Markdown is passed as UTF-8 source, not converted to HTML. The terminal source preview escapes executable terminal control characters and bidi controls. Neither client nor server fetches document links for preview.

Save your changes and exit the native editor. The client asks for confirmation before uploading. `--yes` explicitly allows the scripted save; it does not bypass revision checks. A cancelled or failed save keeps the draft. If no changes were made, no write is sent.

## Revisions, drafts and conflicts

An edit opens the exact current ETag, writes a private local copy, and uses that ETag as `If-Match` on PUT. The client rechecks tenant, principal and role before the write; the server remains the authorization and revision authority. Viewer/commenter access is read-only here. A 412 conflict is not retried or overwritten; the client preserves these files in a private draft directory under `~/.opendoc-terminal/` (mode 0700 on POSIX; file mode 0600):

- `draft.md` — your edited text
- `original.md` — the original baseline
- `metadata.json` — origin, document identity/title and revision, no credential
- `latest.md` — latest server source, if safely available after conflict

Open the latest document in a fresh edit and manually reconcile the saved draft. No automatic merge or replay is attempted, including after uncertain network failures. Inspect the current server document first. Successful verified saves remove only the temporary draft for that editing session; retained conflict/cancelled drafts remain until you remove their private directory. Set `OPENDOC_STATE_DIR` to an explicitly selected private directory, if needed. Retained drafts contain document content in local plaintext; protect them, use a suitable encrypted filesystem, and remove them when no longer needed. Do not synchronize that folder to a shared destination.

The client only implements the documented REST revision contract. The reference's separate Yjs live collection, live presence, rich-text controls, managed OIDC and deployment profiles, production offline sync, and document ACLs are not supported by this terminal client. Nothing here confers production readiness or security certification.

## Acceptance checks

From the checkout root:

```sh
npm ci --prefix opendoc --ignore-scripts
npm test --prefix opendoc/terminal-editor
npm pack ./opendoc/terminal-editor --ignore-scripts
```

The tests run against real local OpenDoc handlers and verify creation, reads, authenticated conditional save, conflicts without overwrite, persisted draft recovery, identity/role drift, endpoint validation, and no cross-origin redirect token leakage. The package is a separate MIT component; all implementation uses the public service contract.
