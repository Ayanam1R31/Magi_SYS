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

## Keys

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+P` (or `Ctrl+K` outside terminals) | Command palette |
| `Ctrl+Shift+N` | New tab |
| `Ctrl+Shift+D` / `Ctrl+Shift+E` | Split the focused pane right / down |
| `Ctrl+Shift+W` | Close the focused pane |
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
  main.js            window, PTYs, omp ACP processes, settings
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

`MAGI_DEBUG=1` prints renderer console output and PTY spawns. `MAGI_SNAP=out.png` (with optional
`MAGI_SNAP_JS` and `MAGI_SNAP_DELAY`) captures the window and quits; it's used for screenshots.

## Roadmap

- A daemon, so panes and omp sessions survive closing the window (resume via ACP `session/load`)
- Resume and list past omp sessions from the sidebar
- Files, Git and Board blocks
- A layout and session restore on launch
- Packaged installer (`electron-builder`)

## License

MIT
