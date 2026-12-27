# Terminal presentation

The [OpenDoc client](../../design.md#terminal-client) passes the selected snapshot and host to the shared terminal runtime. Edit reveals the active block, Split pairs source with a rendered pane, and Preview shows the rendered document. The engine projects headings, links, aligned tables, code tokens, math and supported Mermaid diagrams into terminal cells. Font selection belongs to the terminal.

Native viewing uses the same host with read-only authority, including after reload. The remote menu passes the current session options and resumes after Preview closes. The hidden token prompt leaves stdin in byte mode for the editor. Local and remote writes keep their existing revision checks. Redirected streams, JSON requests and dumb terminals use the scripted view path. Native editing needs a cursor-addressable TTY.

## Decisions & Alternatives

| Decision | Alternative | Rationale |
| --- | --- | --- |
| Use the stream's color depth and the process locale independently | Assume every TTY supports Unicode and color | Monochrome UTF-8 terminals can still display box drawing. A C locale can still support colored ASCII. |
| Test emitted terminal controls and content from the installed package | Draw a synthetic screenshot from stripped text | ANSI styling, grid structure and late worker updates must survive packaging. |

[Requirements](terminal-specs.md)
