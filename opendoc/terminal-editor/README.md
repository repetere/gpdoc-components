# OpenDoc CLI and native editor

MIT-licensed OpenDoc command-line application, with the **actual shared native GPDoc terminal editor engine** and public GPEditor React editor. The platform-neutral engine ships as TypeScript source, compiled JavaScript and bundled runtime dependencies. See [source provenance](SOURCE_PROVENANCE.json) and [third-party notices](THIRD_PARTY_NOTICES.md). No proprietary account, subscription, hosted service, deployment brand or credential is included.

## Build and install

From a repository checkout, Node.js 22+ (Windows native terminals require Node 22.17+ or 24.2+):

```sh
npm ci --prefix gpeditor --ignore-scripts
npm ci --prefix opendoc/terminal-editor --ignore-scripts
npm run package --prefix opendoc/terminal-editor
npm install -g ./opendoc/terminal-editor/gpdoc-opendoc-terminal-0.3.1.tgz
opendoc --version
```

The package can be installed from its tarball offline; its runtime dependencies and prebuilt browser assets are included. The legacy `opendoc-terminal` name remains an alias. No public npm publication is required.

## Local CLI

```sh
opendoc new notes.md --title "Architecture notes"
opendoc new notes.gpdoc.md --title "Managed notes"
opendoc open notes.md                        # native terminal
opendoc open notes.md --mode split --keymap vim
opendoc view notes.md                        # read-only terminal Preview
opendoc edit notes.md                        # local rich browser editor
opendoc edit notes.md --editor terminal
opendoc edit notes.md --editor local         # configured VISUAL/EDITOR
opendoc inspect notes.md --json
opendoc validate notes.md --json
opendoc convert notes.md --to html --output notes.html
opendoc convert notes.md --to docx --output notes.docx
opendoc convert notes.md --to pdf --output notes.pdf
opendoc convert notes.md --to gpdoc --output notes.gpdoc.md
```

`open` defaults to the terminal, `edit` to a transient browser editor. The terminal hybrid Edit reveals the active Markdown block while rendering others, Split shows source and preview, Preview is navigation-only. Ctrl+T cycles views; Ctrl+S saves, Ctrl+Q quits, Ctrl+G Help, F2 Nano/Vim, F3 line numbers, F6 split focus. The same Markdown renderer provides tables, formulas, diagrams, local PNG inspection with explicit consent, selection, syntax highlighting, search, undo and redo. Remote URLs and symlinks are never resolved as images by the terminal host. The browser editor offers Editor, Source, Split and Preview, serves only the chosen document from a random loopback capability URL, and never passes provider credentials to the browser. Close it with Ctrl-C; use `--no-browser` for a headless local test.

Local writes use exact-byte revision fingerprints, a cooperating-writer lock, a same-directory temporary file, and atomic replacement. New files never overwrite existing files. External editors may not honor the lock; network filesystems and simultaneous uncooperative edits are not supported. A managed Markdown envelope follows the [public document profile](../../spec/document-v1.md): the CLI preserves existing header bytes and edits the body only; files with comments/suggestions or slides are read-only in the native and browser editor until a host implements canonical review persistence. No claim of complete managed review validation or live collaboration is made. Use the public standalone validator for full source-review validation within its documented scope.

Local conversion accepts Markdown, HTML, text, Markdown-bearing JSON, DOCX and PPTX text. Outputs: Markdown, managed `.gpdoc.md`, HTML, text, portable JSON, DOCX and text-only PDF (Latin-1; unsupported characters return an error). DOCX/PPTX preserve text and headings, not full office layout. No URL fetching, PDF input, RTF or PPTX generation. Structured sheets/slides JSON is not flattened silently. By default output goes to stdout or a new path; `--in-place` must be explicit and is limited to text formats. Conversion to plain Markdown is an explicit loss of managed metadata in the output, not a default modification to the source.

## Terminal presentation in 0.3.1

Use `opendoc open notes.md --mode preview` to see the rendered document or `--mode split` to compare it with source. Interactive `view` and the service menu's `v ID` open read-only Preview, including for writers. Ctrl+Q returns to the menu or shell. Redirecting either stream, requesting JSON or setting `TERM=dumb` selects scripted output for `view`. Native editing needs both streams attached to a capable terminal.

The terminal sets the font and reports color depth. Check for `NO_COLOR` if syntax colors are missing. A C or POSIX locale selects ASCII borders. Use a UTF-8 locale for box drawing. On a repository checkout, compare the same [test document](test/Review.md) at 104 columns by 37 rows in each mode. Wait for the diagram boxes and formula. The PTY suite checks the actual ANSI bytes, cell layout and fallbacks. Use the terminal's own screenshot facility for visual review.

## Remote OpenDoc

An operator supplies the trusted HTTPS origin and a separately obtained bearer **access token**. No GPDoc cloud default, persistent token cache, implicit provider login, or deployment enrollment.

```sh
opendoc --url https://docs.example.test list --json
opendoc --url https://docs.example.test whoami --json
opendoc --url https://docs.example.test open notes --mode split
opendoc --url https://docs.example.test view notes
opendoc --url https://docs.example.test edit notes
opendoc --url https://docs.example.test new notes --title "Architecture notes"
```

The hidden credential prompt is available in an interactive terminal; `OPENDOC_TOKEN` may be injected through a protected environment for scripts. `OPENDOC_URL` or `--config` sets the intended service origin. `login`/`whoami` verify the current process identity without saving the token. `logout` does not revoke externally issued credentials. For a local synthetic service, run `npm run demo --prefix opendoc` from the repository root, then connect with `--url http://127.0.0.1:8787 --allow-loopback-http`. Never use valuable documents in that volatile test.

Native/loopback browser saves use exact `If-Match` revisions. A failed or uncertain save retains a private recovery draft; a stale revision is never silently overwritten or replayed. The original external editor workflow remains available via `--editor local` or `--editor EXECUTABLE --editor-arg ARG` (no shell). Viewer/commenter access is read-only. The REST server remains the authority; no separate live Yjs session, browser OIDC enrollment, desktop provider grants, external account sharing or hosted GPDoc operations are emulated.

## Private configuration

Use an external JSON file outside the repository, selected with `--config FILE` or `OPENDOC_CONFIG`. Supported fields are explicitly restricted:

```json
{
  "displayName": "Example Workspace",
  "serviceOrigin": "https://docs.example.test",
  "palette": {
    "foreground": "#e5e7eb",
    "background": "#18212b",
    "accent": "#8ac4d0"
  }
}
```

The CLI accepts a display name and palette, with safe contrast fallback. An explicit `--url` overrides the configured origin. Credentials, enterprise branding files, private keys and actual deployment profiles are not stored or included in source packages.

## Compatibility and verification

| GPDoc CLI capability | OpenDoc CLI |
| --- | --- |
| Native Edit/Split/Preview, Nano/Vim, shared renderer | Same engine; OpenDoc host |
| Local open/edit/new/inspect/validate/convert | Supported formats and limits above |
| Local browser editing | Same public rich component, capability-scoped loopback |
| Remote document navigation and conditional saves | OpenDoc REST; hidden or injected bearer token |
| Managed review, signed profile enrollment, live collaboration | Not yet implemented in this host; protected metadata is read-only |
| Google Drive, Microsoft, GitHub/Gist, Context Lakes, GPDoc account operations | Separate integrations, not part of the OpenDoc server contract |

```sh
npm test --prefix opendoc/terminal-editor
npm run test:pty --prefix opendoc/terminal-editor  # actual POSIX terminal + REST
npm run test:web --prefix opendoc/terminal-editor  # install Playwright Chromium from gpeditor first
```

These checks exercise actual entrypoints and the bundled tarball; they are not proof of production enterprise deployment or support for all native terminal emulators. Local drafts may contain plaintext source; keep the private draft directory (default `~/.opendoc-terminal/`, POSIX mode 0700) protected, and delete retained drafts only when no longer needed. No telemetry, implicit content upload or registry release.
