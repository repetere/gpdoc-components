# Terminal presentation requirements

- [x] **OD-TERM-001** When a user opens a document in Edit, Split or Preview on a capable UTF-8 terminal, the client shall use the shared runtime to render inactive headings, links, aligned table grids, highlighted fenced code, supported math and diagrams.
- [x] **OD-TERM-002** When entering the runtime, the client shall use the output stream's color depth, disable color for NO_COLOR or monochrome output, and select ASCII decorations for C or POSIX using the first populated LC_ALL, LC_CTYPE or LANG independently of color.
- [x] **OD-TERM-003** When a user selects native view for a file or REST document, including from the menu, the client shall open read-only Preview even for writers, retain read-only access across reload, accept keys after token entry and return to the calling menu on quit.
- [x] **OD-TERM-004** When either stream is redirected, TERM is dumb or JSON is requested, view shall emit sanitized text or JSON without screen controls and native editing shall refuse startup.
