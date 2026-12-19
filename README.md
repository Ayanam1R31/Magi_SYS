# MAGI_SYS

A neoterminal workspace for [omp](https://omp.sh) (oh-my-pi) on Windows.

It gives omp a better home than a bare PowerShell window: tabs, split panes, a command palette,
and a native **Agent** block that draws omp's conversation, tool calls, diffs and permission
prompts as real UI instead of terminal text. It's styled in greys and white, and the launcher has
an animated, dithered pixel gradient.

![MAGI_SYS launcher](docs/launcher.png)

## Blocks

| Block | Shortcut | What it is |
| --- | --- | --- |
| **Agent** | `Ctrl+Shift+A` | omp drawn natively, over ACP (`omp acp`): streamed answers, collapsible thinking, tool-call cards with inline diffs, permission buttons, a model and mode picker, `/` command completion |
| **omp terminal** | `Ctrl+Shift+O` | The full omp TUI in an xterm.js pane |
| **PowerShell** | `Ctrl+Shift+T` | A plain shell pane |

## Sessions survive closing the window

Terminals and omp sessions don't run inside the window. They run in a small background
**daemon** (`src/daemon.js`) that the app starts on first launch. When you close the window, your
shells keep running, omp keeps working on whatever you asked, and the daemon remembers your tabs
and splits. When you open MAGI_SYS again, it reattaches:

- **Terminal panes** replay their recent output (up to 2 MB each) and pick up live. Full-screen
  programs like omp's TUI are nudged to redraw at the new size.
- **Agent panes** are rebuilt from the daemon's record of the conversation, including answers,
  tool calls, diffs and pending permission prompts. A turn that was still running keeps
  streaming in.

Closing a **pane** or **tab** ends its sessions. To end everything, run **End all sessions and quit**
from the palette. If no window has been attached and nothing is running, the daemon exits by
itself after 10 minutes. It listens on a per-user named pipe and only accepts clients that present
the random token it writes to `%APPDATA%\magi-sys\daemon.json`. Its log is `daemon.log` in the
same folder.

## Agent modes

The **Default / Plan** picker in an Agent pane is omp's own session mode:

- **Default**: omp works normally. It reads, edits files and runs commands, asking permission
  where your omp approval settings say to.
- **Plan**: read-only. omp can look around (read, search) but makes no changes. It drafts a plan
  as a markdown file, and you review it before switching back to Default to carry it out.

Hover over the picker to see omp's own description of each mode.

## Keys

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+P` (or `Ctrl+K` outside terminals) | Command palette |
| `Ctrl+Shift+N` | New tab |
| `Ctrl+Shift+D` / `Ctrl+Shift+E` | Split the focused pane right / down |
| `Ctrl+Shift+W` | Close the focused pane (ends its session) |
| `Ctrl+Tab`, `Ctrl+1…9` | Switch tabs |
| `Ctrl+=` / `Ctrl+-` | Terminal font size |
| In terminals: `Ctrl+C` with a selection, right-click | Copy; right-click with no selection pastes |
| In the Agent: `Enter` / `Shift+Enter` / `Esc` | Send / newline / stop the turn |

Drag the gaps between panes to resize them. Click **folder** in the sidebar to choose the working
folder that new panes open in. To turn the pixel animation down or off, run **Motion** from the
palette; MAGI_SYS also follows the Windows "reduce motion" setting.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer, and `omp` on your PATH (or installed in its
default location, `%LOCALAPPDATA%\omp\omp.exe`).

```powershell
git clone https://github.com/Ayanam1R31/Magi_SYS.git
cd Magi_SYS
npm install
npm start
```

Settings are kept in `%APPDATA%\magi-sys\settings.json` (`cwd`, `ompPath`, `shell`, `fontSize`,
`motion`).

## How it's built

- **Electron** shell with a frameless window and native Windows caption buttons.
- **Terminal blocks**: [xterm.js](https://xtermjs.org) on top of ConPTY, via
  [`@lydell/node-pty`](https://www.npmjs.com/package/@lydell/node-pty), which ships prebuilt
  binaries, so no compiler is needed.
- **Agent block**: spawns `omp acp` and speaks the
  [Agent Client Protocol](https://agentclientprotocol.com) (JSON-RPC over stdio):
  `initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/set_config_option`, and
  `session/update` streaming. It answers `session/request_permission` with on-screen buttons.
- **Pixel field** (`src/renderer/pixelfield.js`): a low-resolution canvas scaled up with
  `image-rendering: pixelated`. Each pixel re-rolls its dither threshold on its own staggered clock,
  which makes the shimmer. It renders a planet limb, a fading strip and a band, in an
  8-step grey palette.

```
src/
  main.js            window and settings; relays between the UI and the daemon
  daemon.js          background process that owns every PTY and omp session
  daemon-client.js   finds or starts the daemon and talks to it
  daemon-common.js   pipe path, message framing, PATH lookup
  preload.js         the small bridge the UI is allowed to use
  renderer/
    index.html       layout
    styles.css       the grey/white theme
    app.js           tabs, split panes, sidebar, palette, shortcuts
    terminal.js      terminal block (xterm.js)
    agent.js         agent block (ACP client + UI)
    markdown.js      small, escaping markdown renderer
    pixelfield.js    animated dithered pixel gradient
```

### Debug hooks

`MAGI_PROFILE=name` runs a completely separate profile (its own settings, daemon and sessions),
which is handy for testing. `MAGI_DEBUG=1` prints renderer console output. `MAGI_SNAP=out.png` (with optional
`MAGI_SNAP_JS` and `MAGI_SNAP_DELAY`) captures the window and quits; it's used for screenshots.

## Roadmap

- Resume and list past omp sessions from the sidebar (ACP `session/list` / `session/load`), including after a reboot
- A tray icon showing the daemon and its running sessions
- Files, Git and Board blocks
- Packaged installer (`electron-builder`)

## License

MIT
