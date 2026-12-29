# GPEditor — MIT rich Markdown editing component

This is the actual shared React/Tiptap WYSIWYG editing component used by GPEditor, not the text-only OpenDoc example, a screenshot, or a recreated editor. It is Repetere's standalone rich editor source under the MIT license. It has no required GPDoc service, account, identity provider, API token, or telemetry. The surrounding proprietary application, hosted backend, PDF/export implementation, terminal editor, VS Code and browser integrations, collaboration transport, and organization configuration are not included in this package. Host applications own their storage, permissions, lifecycle and integration UI.

## Build and install from GitHub

Clone the public repository in your approved environment, then use Node.js 22+ and a trusted internal npm mirror if required:

```sh
git clone https://github.com/repetere/gpdoc-components.git
cd gpdoc-components/gpeditor
npm ci --ignore-scripts
npm run typecheck
npm run build
npm run test:package
npm pack --ignore-scripts
```

The resulting `opendoc-gpeditor-0.1.0.tgz` is a standard ESM package, with TypeScript declarations and an exported stylesheet. Install it from a local file in your approved application (React 18 or 19):

```sh
npm install /path/to/opendoc-gpeditor-0.1.0.tgz
```

No npm registry publication is necessary. The package's lockfile pins the tested development build. A consuming application should have its own lockfile and separately review its dependency resolution/SBOM. CommonJS is not supported (the upstream Markdown adapter's UMD entry cannot load reliably under Node); use ESM/React and a modern bundler.

## React usage

```tsx
import React, { useState } from 'react';
import { GpdocEditor } from '@opendoc/gpeditor';
import '@opendoc/gpeditor/styles';

export function DocumentEditor() {
  const [markdown, setMarkdown] = useState('# Hello\n\nEdit **Markdown**.');
  return <GpdocEditor value={markdown} onChange={setMarkdown}
    theme="light" fitContentToWindow gutterVisible imageEditMode="modal" />;
}
```

`GpdocEditorRef` exposes Markdown read/write, insertion, formatting, search/replace, selection and view controls. Read-only rendering uses `editable={false}`. Source mode is a host-controlled textarea sharing the same Markdown state, as demonstrated by the local demo. The editor includes headings, inline formatting, nested lists, task lists, tables, editable images, Markdown links, code highlighting, search, block gutter and optional local comment/suggestion/awareness presentation hooks. It does not automatically persist, transmit or commit documents; use host-controlled conditional revision checks before saving to OpenDoc or other services. Rich serialization may normalize Markdown syntax, so review differences before persisting byte-sensitive content.

### Run the actual editor demo

```sh
npm run build
npm run demo
# open http://127.0.0.1:4173/demo/
```

The demo renders the built distributable, with Editor, Source and read-only Preview modes, dark/light theme, editable table, synthetic local image and local Markdown download. It does not require a hosted service or real user data. To execute the browser regression:

```sh
npx playwright install chromium
npm test
```

An already-installed Chromium can be used via `CHROMIUM_PATH=/path/to/chromium npm test`. Tests launch a local-only development server, use the built library, exercise actual edits/source/preview/theme, record screenshots and assert there are no external requests for the synthetic fixture.

## Enterprise integration and branding

Supply the `designTheme` tokens and optional trusted host callbacks at runtime from a privately controlled configuration file. The public component has no embedded organization name, logo, URL, access token, SSO settings or enterprise credentials. Keep these values out of public source control and releases. Theme controls intentionally accept constrained CSS values. The host is responsible for approved assets, authentication, authorization, storage, policies and managed deployment. The existing OpenDoc REST API can serve documents to this component but this package does not implement a service account or server adapter, and does not change the existing reference clients automatically.

## Security boundaries

This is an editing component, not a Markdown/HTML security boundary. Images and links can refer to local or external URLs; the browser may load image URLs and the host decides permitted origins. Do not load unreviewed hostile documents in a privileged host. Apply a restrictive Content Security Policy, validate/sanitize untrusted content and URL schemes as needed, configure image and link allowlists, avoid third-party resources, and keep optional embed callbacks narrowly scoped. Formula and Mermaid preview engines are optional host-provided globals and are not included or loaded by this package. The inherited Mermaid adapter requests `securityLevel: 'loose'`; do not enable it for untrusted Markdown until your host enforces a strict renderer/sanitizes output. Raw HTML support and special preview callbacks require independent security review before production enterprise use. No enterprise security certification is implied.

## License and provenance

MIT, copyright (c) 2026 Repetere. [LICENSE](LICENSE). The 24 source files have their exact upstream Git blob IDs in [SOURCE_PROVENANCE.json](SOURCE_PROVENANCE.json); packaging, demo and documentation are separate from the original editor source. Dependencies are standard separately installed packages and have their own licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the locked dependency inventory; no third-party source, font, image, proprietary GPDoc logo, hosted service or branding file is separately copied from the private repository. The illustrative SVG in the test demo is newly authored synthetic artwork, under the same MIT license.

## Formula image downloads

Provide KaTeX as `window.katex` and include its stylesheet before mounting the editor, as in the demo. Use the download button beside an inline formula or open a block formula's controls and choose Download. SVG, PNG and double-resolution PNG use a local MathJax renderer with black paths on white. No formula is sent to a service. Keep the generated renderer chunk with the distribution. Unsupported symbols, invalid previews and oversized images produce an error without changing the source.
