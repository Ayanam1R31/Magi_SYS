# MAGI_SYS

A neoterminal workspace for [omp](https://omp.sh) (oh-my-pi) on Windows.

It gives omp a better home than a bare PowerShell window: tabs, split panes, a command palette,
and a native **Agent** block that draws omp's conversation, tool calls, diffs and permission
prompts as real UI instead of terminal text. It's styled in greys and white, with a little orange and blue along the bottom, and the launcher has
an animated, dithered pixel gradient.

![MAGI_SYS launcher](docs/launcher.png)

## Blocks

| Block | Shortcut | What it is |
| --- | --- | --- |
| **Agent** | `Ctrl+Shift+A` | omp drawn natively, over ACP (`omp acp`), with everything the omp terminal has (see below) |
| **omp terminal** | `Ctrl+Shift+O` | The full omp TUI in an xterm.js pane |
| **PowerShell** | `Ctrl+Shift+T` | A plain shell pane |

## The Agent pane

Everything you can do in omp's terminal UI, you can do in an Agent pane:

| omp terminal | Agent pane |
| --- | --- |
| Streamed answers, thinking, tool calls, diffs | Rendered as markdown, a collapsible *thinking* block, tool cards with inline diffs |
| Permission prompts | Buttons on the card; `Ctrl+Enter` approves |
| Steering: type while omp works | `Enter` while omp works adds your message to the turn it is running (marked *added mid-turn*); omp reads it at its next step. If omp turns out to have nothing running, it is sent as a normal message |
| Follow-up queue | `Ctrl+Enter` queues a message for when omp finishes; `Alt+Up` pulls it back to edit |
| Model, thinking level, plan mode | Pickers in the pane's bar; `Ctrl+P` next model, `Alt+M` open the model list, `Shift+Tab` next thinking level, `Ctrl+T` thinking on/off |
| Status line | Under the message box: model, thinking, context used, cost, plan limits (5 h / 7 d), folder |
| `/resume` | `/resume` (or **sessions**) lists omp's saved conversations for this folder, or all folders; click one, or type to filter and press `Enter`. `/resume <words or id>` jumps straight to a match |
| `/new`, `/fork`, `/copy`, `/hotkeys` | New session, fork this one, copy omp's last answer, list the keys |
| Branch a conversation | **fork** copies the conversation into a new session |
| Hold Space to talk | Hold `Space` in the message box (or click **mic**): omp's own speech-to-text listens, your words appear as you speak, and releasing `Space` finishes. A quick tap still types a space; `Esc` cancels |
| Images and files | Paste an image, drop files on the pane, **+ attach**, or type `@` to pick a file from the folder |
| `!cmd` / `!!cmd` | Runs the command with omp's shell. `!` adds the output to your next message; `!!` only shows it |
| Questions from omp (its ask tool, plan approval) | A form card with choices and text fields |
| `/` commands | Completion menu as you type `/`, with omp's commands plus the ones above that only omp's terminal handles itself |
| History, `Ctrl+R` | `Up` / `Down` step through earlier messages; `Ctrl+R` searches them |
| Retry, tool detail, transcript search | `F5` or `Alt+R` retries; `Ctrl+O` or **tools:** switches tool output between concise, detailed and hidden; `Alt+/` finds text |
| Compaction and retries | Shown as notes in the transcript |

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

When a plan is ready, omp asks in a form card whether to approve and run it, refine it, or do
something else. Hover over the picker to see omp's own description of each mode.

## Keys

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+P` (or `Ctrl+K` outside terminals and message boxes) | Command palette |
| `Ctrl+Shift+N` | New tab |
| `Ctrl+Shift+D` / `Ctrl+Shift+E` | Split the focused pane right / down |
| `Ctrl+Shift+W` | Close the focused pane (ends its session) |
| `Ctrl+Tab`, `Ctrl+1…9` | Switch tabs |
| `Ctrl+=` / `Ctrl+-` | Terminal font size |
| In terminals: `Ctrl+C` with a selection, right-click | Copy; right-click with no selection pastes |
| In the Agent: `Enter` / `Shift+Enter` / `Esc` | Send (while omp works: add to its turn) / newline / stop the turn |
| In the Agent: `Ctrl+Enter`, `Alt+Up` | Queue a follow-up, take the last queued message back |
| In the Agent: `Ctrl+P`, `Alt+M`, `Shift+Tab`, `Ctrl+T` | Next model, model list, next thinking level, thinking on/off |
| In the Agent: `Up` / `Down`, `Ctrl+R`, `F5` | History, history search, retry the last message |
| In the Agent: `Ctrl+O`, `Alt+/`, `Alt+PgUp` / `Alt+PgDn` | Expand tools, find in transcript, jump between your messages |
| In the Agent: `Ctrl+U` / `Ctrl+K` / `Ctrl+Y`, `Ctrl+J` | Delete to line start / line end, paste it back, newline |
| In the Agent: `Alt+Shift+C`, `Ctrl+Home` / `Ctrl+End` | Copy the message box, top / bottom of the transcript |
| In the Agent: hold `Space` | Talk; release to finish, `Esc` to cancel |

Double-click a tab (or run **Rename tab** from the palette) to name it; an empty name goes back to
following the focused pane's title. Names are kept when you close and reopen the window.

Drag the gaps between panes to resize them. To rearrange, drag a pane by its header (or a whole
tab by its tab): drop it on the left, right, top or bottom edge of another pane to split there, in
the middle to swap the two, on a tab to move it into that tab (hovering a tab switches to it), or
on **+** to give it its own tab. Dragging tabs along the tab bar reorders them. The palette has the
same moves as commands (**Move pane to tab**, **Bring tab here, side by side**). Sessions keep
running through every move. Click **folder** in the sidebar to choose the working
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
  sessions (`session/new`, `load`, `list`, `fork`), prompts with text, image and file blocks,
  `session/update` streaming, permission requests, and `elicitation/create` forms. It also uses
  omp's own extensions: `_session/steering` for steering, `_omp/usage` for plan limits, and
  `_omp/sessions/listAll` for the all-folders session list. `!` commands run on `omp bash`.
- **Voice input**: a helper `omp --mode rpc` process (`dictation_start` / `dictation_stop`, with
  live `dictation_transcript` events). omp records and transcribes on your machine with the
  speech model in its config, the same as in its terminal. It needs `stt.enabled: true` in omp's
  settings (omp's terminal asks the first time you hold Space; or run `/settings` there).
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

- A tray icon showing the daemon and its running sessions
- Files, Git and Board blocks
- Packaged installer (`electron-builder`)

## License

MIT
