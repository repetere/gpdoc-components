# GPDoc components

Open-source skills and components for GPDoc.

[Website and documentation](https://repetere.github.io/gpdoc-components/)

## OpenDoc

[OpenDoc](https://repetere.github.io/gpdoc-components/opendoc/) is an original portable document-service foundation. The [runnable local reference](opendoc/README.md) includes a tenant-scoped text API, conditional revisions, signed deployment profiles, a PostgreSQL store adapter, a strict access-token authentication adapter, experimental authenticated Yjs collaboration rooms, browser OIDC login with server-owned account mapping, optional shared PostgreSQL auth state, and an authenticated text editor. Collaboration uses a separate state model and custom WebSocket protocol; the text editor uses separate revision-checked REST saves, and this is not a production multi-instance service. The browser login adapter is tested with an isolated identity provider, not a production enterprise deployment. The [MIT-licensed reference clients](opendoc/docs/reference-clients.md) include the browser REST editor, an opt-in separate Yjs live text editor, [VS Code native Markdown extension](opendoc/vscode-extension/README.md), and [native terminal and browser CLI](opendoc/terminal-editor/README.md). The VS Code reference client is source-text; the CLI includes the actual MIT native and React editors. These are not the complete GPDoc application; the public repository also includes the actual shared [MIT GPEditor WYSIWYG component](gpeditor/README.md) as a separately installable React package, not the complete proprietary app or Chrome/Safari extensions. Cloud object-storage adapters, production provider validation, rich-text integration and managed deployment enrollment remain planned. See [AWS, GCP, Azure and open-source Kubernetes reference architectures](opendoc/docs/deployment.md) for the proposed production boundaries and validation requirements.

### Build reference clients locally

- **GPEditor rich Markdown component (React):** [package source, local build and install](gpeditor/README.md). The standalone package is the actual shared WYSIWYG editor; storage, auth, branding and host UI are independently configured.

- **Web:** [REST editor](opendoc/docs/web-client.md) and [experimental live editor](opendoc/docs/live-editor.md).
- **VS Code (Node.js 22+):** `npm run package:vsix --prefix opendoc/vscode-extension`; install the generated unsigned local VSIX. No separate packaging dependencies.
- **Terminal (Node.js 22+):** `cd opendoc/terminal-editor`, then [build the terminal package](opendoc/terminal-editor/README.md#build-and-install) and install `gpdoc-opendoc-terminal-0.3.0.tgz`. Native Edit/Split/Preview, rich loopback browser editor, local conversion and revision-checked REST saves.

Real endpoints, identity-provider settings, trusted keys, access tokens and organization branding are operator-controlled configuration outside source control. The generic reference clients do not implement signed-profile enrollment, managed OIDC desktop login, or production certification. Read the [reference client guide](opendoc/docs/reference-clients.md) and [signed profile contract](opendoc/docs/profile.md).

## Skills

- [GPDoc Markdown](INSTALL.md): create and edit GPDoc Markdown, comments, and pending suggestions with ordinary file tools. No GPDoc client or additional service is required.

The [deployable OpenDoc server guide](opendoc/docs/server.md) covers PostgreSQL/OIDC composition, explicit administration, TLS, health checks, container packaging and operating boundaries.

## Install the skill

### Claude Code marketplace

Review the [skill source](skills/gpdoc-markdown/SKILL.md), then run:

```bash
claude plugin marketplace add repetere/gpdoc-components
claude plugin install gpdoc-markdown@gpdoc-components
```

Start a fresh Claude Code session and use:

```text
/gpdoc-markdown:gpdoc-markdown Create a GPDoc project brief at brief.md.
```

The public `gpdoc-components` marketplace is maintained by Repetere. This is not a claim of inclusion in Anthropic's directory or `claude-plugins-official`; directory publication requires a separate submission and approval. See [installation, updates, and verification](INSTALL.md#claude-code).

The plugin bundles the same standalone MIT-licensed skill below. It has no MCP server, hooks, account setup, or GPDoc application dependency. It uses your agent's existing file tools and permissions. Rendering, cloud synchronization, and live collaborative editing are separate capabilities.

### Codex and manual installation

Choose [Claude Code, Codex, or manual installation](INSTALL.md#quickstart-choose-your-agent), then create your first file. The [website quickstart](https://repetere.github.io/gpdoc-components/#quickstart) includes copyable commands and the full skill instructions.

## Standalone document profile

- [Canonical document profile](spec/document-v1.md)
- [Client compatibility matrix](spec/compatibility.md)
- [Interoperability fixtures](fixtures/manifest.json)
- [Optional read-only validator](tools/validate_gpdoc.py), with no GPDoc client or plugin dependency

## Structured slides, notebooks and scripts

The same standalone skill now covers JSON slide arrays, web/desktop notebook dialect preservation and script code/source fields. See [structured file guidance](skills/gpdoc-markdown/references/structured-files.md). These formats are not interchangeable across every client. Use `python tools/validate_structured.py file.gpdoc.json` for bounded read-only shape checks, with no third-party packages. Unknown structured slide objects are deliberately reported unsupported, not flattened.

See the [actual agent exercise and limits](tests/agent-exercises.md), including saved synthetic outputs and independent preservation assertions.

## Checks

Run `python -m unittest discover -s tests` to validate the examples, fixture expectations, review invariants and reference links. Run `python tools/validate_gpdoc.py path/to/document.md` to check a document. JSON needs only Python 3.10+; YAML validation optionally uses PyYAML.

The website's browser regression checks run separately: install `playwright==1.62.0` with pip, run `python -m playwright install chromium webkit`, then run `python tests/browser/test_reference_layout.py`. Repeat with `BROWSER_ENGINE=webkit` for Safari's engine. The checks cover narrow phones, tablets, desktop widths, expanded reference content, code-block scrolling, navigation, and the interactive preview. CI runs both engines.

With Node.js 22+, run `npm ci --prefix opendoc --ignore-scripts`, then `npm test --prefix opendoc` for OpenDoc API, HTTP, profile, authentication and storage-port checks. Real database checks are separate; see [PostgreSQL test setup](opendoc/docs/postgres.md).

The distributable plugin is in [`plugins/gpdoc-markdown`](plugins/gpdoc-markdown). It contains only the skill, text documentation, manifests, license, privacy disclosure, and brand icon. Repository validators, tests, and website code are development resources, not part of the installed plugin.

For a plugin release, increment the version in `.claude-plugin/plugin.json`, run `python tools/build_claude_plugin.py --write`, then run the tests. Run `claude plugin validate --strict plugins/gpdoc-markdown` and `claude plugin validate --strict .claude-plugin/marketplace.json`, then install from the marketplace and check `claude plugin details gpdoc-markdown`. The builder checks generated files without changing them when called without `--write`.

## License

[MIT](LICENSE), copyright (c) 2026 Repetere. The standalone skill includes its own copy of the license. The [GPDoc brand icon](assets/NOTICE.md) is excluded from the MIT license.

## Privacy and support

See the [standalone plugin's privacy disclosure](PRIVACY.md). For support, use [GitHub issues](https://github.com/repetere/gpdoc-components/issues) or support@gpdoc.io. Send private privacy or security reports by email, without posting sensitive documents in a public issue.

