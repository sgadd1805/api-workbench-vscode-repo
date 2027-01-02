# API Workbench for VS Code

[API Workbench](https://github.com/sgadd1805/api_workbench) inside VS Code: build, send and debug HTTP,
GraphQL, gRPC, WebSocket and Server-Sent Events requests against your own services, in an editor tab.

**Command Palette (⇧⌘P / Ctrl+Shift+P):**

| Command | What it does |
|---|---|
| **API Workbench: Open** | Opens the app in an editor tab. |
| **API Workbench: Search Everywhere** | Opens the app's search: requests, API operations, files by name, actions, settings and pages. **Shift Shift** does it too, in API Workbench's tabs and view. |
| **API Workbench: Open Tools** | Opens the Tools window (JWT, Base64, JSON, diff, hashes, …) beside it. |
| **API Workbench: Open Notes** | Opens Notes beside the app. |
| **API Workbench: Show Data Folder** | Reveals the data folder in use (the desktop app's, when shared). |
| **API Workbench: Record Audio** | Records from the microphone into a file you pick. The status bar shows the time and a live wave of the sound. Click it (or run **Stop Recording**) to stop. |
| **API Workbench: Play Text as Sound…** | Plays the selected text (or text you type) on the speakers as tones, now: for a computer that is recording to decode. |
| **API Workbench: Decode Audio Message…** | Reads a message sent as sound out of a WAV (also on a WAV's Explorer menu, and the **Decode Message** button after recording). |
| **API Workbench: Save Text as Audio…** | Turns the selected text (or text you type) into a WAV of tones that **Decode Audio Message** or `audiomodem.py` can read. |
| **API Workbench: Extension Settings** | Opens the settings below. |

The **API Workbench** icon in the activity bar opens a view with the desktop app's pages in seven groups that fold: Requests, Code, Run,
Data, Work, Claude and More. Picking a page opens it in the app's tab, and its group unfolds. **Audio** lists the extension's audio commands,
and **Settings** opens the app's own. The view's **⋯** menu has Tools and Notes as tabs of their own, the data folder and the
extension's settings. Once the app is open, the view follows the app's left bar: its order, hidden pages, counts and which page is open.

**Projects** (in *Work*) lists every project with its code folder, branch, tasks and latest run. Open a row to start or stop tasks, open a run or switch to
that project.

**Dashboard** runs tasks and pipelines at the times you choose, and shows your data in panels: saved queries as numbers, tables or charts, flagged log
lines, request results and task states. Schedules run only while VS Code or the desktop app is open. With API Workbench's tab closed, one that is due
opens the tab behind the file you are editing, because the app's page is what runs it. It waits for a
pause in your typing first; click in the file to type on. With several windows open, only one of them runs it.

**Alerts,** on the Dashboard, tell you when an AWS Batch job or a GitLab pipeline you watch fails, or a schedule's run. They look once a minute while VS Code
is open, also with API Workbench's tab closed, and only read. The message appears in a VS Code window, with a button that opens the job or pipeline; with several windows open,
one of them shows it. VS Code has no system notifications for extensions, so while you are in another program you see it when you come back. When the AWS
sign-in expires you are told that nothing is watched until you sign in again.

**Job schedules** (in *Data*) shows when AWS next starts each job, in your own time zone, and warns when that is close to a run that is going now. Scripts in
pipelines that submit AWS Batch jobs say so before they start. AWS is only read; the page names any permission your role is missing.

**Obsidian vault** (in *Work*) connects the folder of an Obsidian vault. You can read, search and edit its notes, and run the SQL blocks in them, read-only, on a
Postgres connection you have saved. A query runs only when you press **Run**. `dataview` blocks (`TABLE`, `LIST`, `TASK`, `CALENDAR`) show their results; `dataviewjs`
stays text. It uses the files directly: Obsidian needs no plugin and doesn't have to be open.

**Meeting notes** (in *Work*) has Claude write a summary, decisions and to-dos from a transcript that Teams or Zoom saved, or that you paste. You check them against
what was said and save them to your vault. A transcript holds what other people said: it is sent only when you press **Write the notes**, without the lines you leave out.

**Story changes** shows what changed for each story or branch and how much of it you have read. A ticket ID in a branch's name makes it that
story's. The files that matter most come first; tests, formatting and generated files are folded away. Tick a file once you have read it: if it
changes again the tick clears, and you see only what's new since then. Tag stories and branches to epics of your own to follow several together.

**Release check** (in *Code*, or *In a release?* on a story) tells whether all of a story is in a release branch. It recognises commits that were cherry-picked,
squashed or undone again, shows the lines that differ where one was picked with changes, and lists the database changes and settings the missing ones need.
It never changes your branches: you copy the cherry-pick command and run it yourself.

Below the sections, **Edited by Claude** lists every file Claude Code edited or created, under the session that did it, newest first,
and keeps up while Claude works. It shows the sessions started in the folders open in VS Code (all of them when no folder is open) and
needs no project. Click a file to see what changed since before Claude first edited it in that session. For a file one of Claude's
subagents edited first, that is since the last commit. The list comes from the sessions Claude Code saves on your computer, which it deletes after 30 days
unless its `cleanupPeriodDays` setting says otherwise. Files changed by a command Claude ran, such as `sed` or a code generator, aren't
in it, because the sessions don't name them.

**Recent Files,** below that, lists the last 50 files you had in front in VS Code, newest first, from any folder. Each workspace has its own list,
which is still there after a restart. Click a file to open it again. The × on a row takes it off the list, and **Clear Recent Files** at the top empties it.

**Markdown history,** under *Code*, is a page with every Markdown file you opened, in any workspace or window, and in the desktop app when its data is
shared: by day with the times, or by file with how often. It has no limit on the number of files, and needs no project. Filter it by name or folder, and click a file to open
it in VS Code. It is kept from the moment this version is installed, whether or not API Workbench is open; Markdown files that were in a workspace's Recent
Files then are listed under *Earlier*, without a date. A Markdown preview opened without the file's text isn't listed.

**Shift Shift elsewhere in VS Code:** it is left alone there, as keymaps such as IntelliJ's use it. To have it open this search from
any editor, add to `keybindings.json`: `{ "key": "shift shift", "command": "apiWorkbench.searchEverywhere" }`.

**Settings:**

| Setting | Default | What it does |
|---|---|---|
| `apiWorkbench.dataFolder` | `desktop` | `desktop` shares the desktop app's data folder: projects, history, accounts and settings, secrets included. `extension` keeps the extension's own. Takes effect after a window reload. |
| `apiWorkbench.theme` | `vscode` | `vscode` uses VS Code's color theme and fonts, and changes with them. `app` uses the app's own look (its Settings → Theme). Takes effect the next time a tab is opened. |
| `apiWorkbench.openLinksIn` | `vscode` | Where web pages the app opens are shown: a VS Code tab (Simple Browser) or your default `browser`. |
| `apiWorkbench.recordingDevice` | empty | The microphone **Record Audio** and speaking to the Claude chat use; empty for the system default. |
| `apiWorkbench.audioMessageBaud` | `fast` | Speed of **Play Text as Sound** and **Save Text as Audio**: `fast`, or 50, 100, 200 or 400 baud for `audiomodem.py` and older versions. **Decode** reads all of them. |

## Privacy: what the extension uses

- **The desktop app's data**, with `apiWorkbench.dataFolder` set to `desktop` (the default): its projects, history,
  accounts and settings. To open the secrets in them, VS Code asks the system for the desktop app's key once: on
  macOS a Keychain prompt for "api-workbench Safe Storage" (choose **Allow**, not **Always Allow**). The key is
  then kept in VS Code's secret storage. Set the setting to `extension` to keep separate data and never ask.
- **The microphone**, only while **Record Audio** is recording or the Claude chat is listening (its microphone button), through ffmpeg or sox; the system asks first.
  What you say to the Claude chat is written down by the Whisper on your computer. It is kept in memory only, never in a file, and Claude gets only the text you send.
  A message played as tones (**Play Text as Sound**) is decoded there the same way.
- **The speakers**, only while **Play Text as Sound** plays.
- **The network**: the requests you send, to the hosts you choose. Servers it can run (mock server, proxy,
  OpenTelemetry receiver, MCP server, and the one that refuses addresses for a task limited by *What runs may reach*) run only when you start them, and listen only on this computer, unless you
  turn on the proxy's option to accept devices on your network (it has no password: use it on networks you trust).
- **GitLab, Rally, AWS and Postgres**, only after you connect them: the app reads from the address you give and changes nothing there. One look has an effect: AWS counts it as a receive when you look at the messages of an SQS dead-letter queue, so you are asked first.
- **Claude**: the optional Claude chat ("Why did this fail?", "Ask Claude", "Review changes", questions to a database, requests described in words, suggested tests, a Rally ticket held against your branch, a QA test plan for one, why a Batch job failed, why a Java service hangs, notes from a meeting's transcript, setting up the app by asking, running your tasks and pipelines by name or tag) runs on Amazon Bedrock in your company's own AWS
  account, never at Anthropic, and is off until you set it up on its page. With a private address filled in (AWS PrivateLink, reached
  through your network or VPN) it uses only that. Without one, what you ask about goes over the internet, encrypted, to Amazon's public address.
  Its view also lists the Claude Code sessions saved on the computer the extension runs on. They are only read, and not sent.
  The *Claude Code setup* page reads and changes Claude Code's own files there (`~/.claude`, `~/.claude.json` and the project's), only as you ask, and sends nothing. *Write it with Claude…* on it is part of the chat.
  The *Knowledge* page, once you turn it on, keeps a searchable copy of what was said in those sessions in the extension's data folder, without the passwords and tokens it recognises. It isn't encrypted, and nothing of it is sent. It needs VS Code 1.101 or newer.
  Its setup can take the AWS profile, address and model from Claude Code's `settings.json`, only when you press the button for it.

There is no telemetry: nothing is sent anywhere you haven't pointed it at.

## Recording audio

VS Code doesn't give webviews the microphone, so **Record Audio** runs [ffmpeg](https://ffmpeg.org) from the
extension host (`host/recorder.js`), or sox's `rec` on macOS and Linux when there's no ffmpeg. Install one first
(`brew install ffmpeg`, `sudo apt install ffmpeg`, `winget install ffmpeg`); the extension looks on your PATH and in
the usual install folders.

- The file is WAV, unless you give it another extension ffmpeg knows (`.m4a`, `.mp3`, `.flac`).
- On macOS the first recording makes the system ask whether VS Code may use the microphone. If you said no, allow it
  in System Settings → Privacy & Security → Microphone.
- Another microphone: set `apiWorkbench.recordingDevice`. With ffmpeg, on macOS a name or number from
  `ffmpeg -f avfoundation -list_devices true -i ""`, on Linux a PulseAudio source, on Windows a name from
  `ffmpeg -list_devices true -f dshow -i dummy` (empty: the first one). With sox it is `AUDIODEV`.
- Stopping asks the recorder to finish the file, so it is complete; closing VS Code while recording does the same.
- Recordings are mono at 48 kHz (WAV: 16-bit PCM), the format **Decode Audio Message** reads.

## Text as sound

**Play Text as Sound**, **Save Text as Audio** and **Decode Audio Message** are the app's own code (`api_workbench`'s `main/audiomodem.js` and
`main/fasttones.js`), so nothing needs installing. There are two formats, and decoding takes either:

- **`fast`**, the default: about two and a half seconds for a sentence, made for a speaker and a microphone with echoes and noise between them. Each symbol
  is six tones at once, and an error-correcting code makes up for the ones a room swallows. Both computers need a version that has it.
- **50, 100, 200 or 400 baud:** the format of `audiomodem.py`, for that script and for versions before `fast`. A WAV from either decodes in the other, and for
  the same message and id it is byte for byte the same (`test/fixtures/audiomodem.json` holds vectors made with the Python). It takes 4 to 25 seconds for
  a sentence, and echoes in a room easily spoil it.
- In both, a decoded message is checked against its SHA-256: it is exact or isn't shown.
- To send one: the receiving computer runs **Record Audio**; the sending one runs **Play Text as Sound** (it plays with
  `afplay` on macOS, `paplay`, `pw-play` or `aplay` on Linux, PowerShell on Windows, or `ffplay`; **Cancel** on its
  notification stops it). When the sound ends, stop recording and pick **Decode Message**, or let the
  Claude chat's microphone listen. **Save Text as Audio** writes the same sound to a WAV, to play later or send as a file.
- Decoded text opens in a new editor; data that isn't text can be saved to a file.
- Live send and receive (`audiomodem.py send` / `receive`, with ACKs and retries) aren't in the extension.

## How it works

This project doesn't copy the app. It depends on the `api-workbench` package, pinned to a commit in
`package.json`, and runs the app's own code:

- **Pages:** the app's `index.html`, `tools.html`, `notes.html` and `logs.html` load unchanged in webview
  panels (`host/panels.js`).
  - A `<base>` points at the package, so its ES modules, styles and assets load as they are.
  - Each page keeps its own Content-Security-Policy, with the webview's resource origin in place of `'self'`.
  - After the app's styles come `webview/layout.css` (fits the pages to an editor tab) and `webview/theme.css` (VS Code's
    colors and fonts, unless `apiWorkbench.theme` is `app`).
  - VS Code doesn't serve files to a frame inside a webview, so the side panel's Tools iframe gets its page from the
    main one (`webview/bridge.js`, `webview/embedded.js`).
- **The bridge:** `webview/bridge.js` stands in for Electron's `ipcRenderer`. Then the app's own `preload.js`
  runs unchanged and builds `window.electronAPI`, so the UI calls the backend exactly as in the desktop app.
- **The activity bar view:** `host/sections.js` and `webview/sections.js` draw the pages of the app's left bar, in the app's groups and with its icon drawings. The bridge
  reports the pages the app has now, and has it open the one that was picked. A new page in the app has to be added to `SECTIONS`; a test
  fails if one is missing.
- **Recent Files:** `host/recentfiles.js` follows VS Code's tabs and keeps the paths in the workspace's own state.
- **Markdown history:** `host/mdhistory.js` follows every window's tabs and adds a line per opened file to `md-history.jsonl` in the data folder, also before
  the backend runs. The page is the app's; a file picked on it opens in VS Code (`host/desktoponly.js`).
- **Edited by Claude:** the app's `main/claudeedits.js` reads Claude Code's session files, on from where it stopped, and `host/editedfiles.js`
  shows the list. Neither needs the backend. The files' format is internal to Claude Code: a new version can change it.
- **The backend:** the app's `main/*.js` modules run in the extension host and register on `host/ipc.js` instead
  of Electron's `ipcMain` (`host/backend.js`). Requests, gRPC, WebSockets, git, tasks, logs, the mock server,
  the proxy, OpenTelemetry and MCP all run from there.
- **Electron stand-in:** when those modules `require('electron')`, they get `host/electron.js`:

  | Electron | VS Code |
  |---|---|
  | `app.getPath('userData')` | the extension's global storage folder |
  | `dialog` | `vscode.window.showOpenDialog` / `showSaveDialog` |
  | `shell` | web links in a VS Code tab (`host/browser.js`), files with `vscode.env.openExternal`, Reveal in Finder / Explorer |
  | `safeStorage` | when sharing the desktop app's data, its own format and key (`host/desktop.js`); otherwise AES-256-GCM, with the key in VS Code's SecretStorage (the OS keychain) |
  | `BrowserWindow` for app pages | a webview panel |
  | the trash | `vscode.workspace.fs`, to the system's trash |

- **Stand-ins:** `host/terminal.js` opens the app's shells as VS Code terminals, in place of node-pty (a native package,
  left out of the `.vsix`). `host/desktoponly.js` answers for the desktop app's menu bar and meeting recording.
- **Packages:** the file editor's and terminal's libraries are where npm puts them, beside `api-workbench` rather than in it, so
  `host/panels.js` rewrites their addresses in the page's import map, and the map's hash in the page's policy.

To update to a newer version of the app, change the commit in `package.json` and run `npm install`. New `main/*.js` modules
have to be added to `MODULES` in `host/backend.js`; a test fails if a channel the pages use has no handler.

## Differences from the desktop app

- **Login opens in a VS Code tab.** In the desktop app, Session → Login → **Open** opens a built-in browser window
  whose cookies **Use session** copies. Here **Open** opens the URL in a VS Code tab (Simple Browser), whose cookies
  the extension can't read: sign in there, then copy the cookie or token (**Developer: Open Webview Developer
  Tools** → Application → Cookies, or a request's `Authorization` header) into the project. Many sign-in pages
  refuse to run inside another page; the message after **Open** offers your own browser for those (or set
  `apiWorkbench.openLinksIn` to `browser`). **Use session**, the login window's network capture and **Investigate**
  say so when used; **Import → HAR…** with a HAR saved from your browser still works.
- **Token sources with browser sign-in** (OAuth 2.0 with PKCE) open your own browser, and need a redirect URL on this computer, such
  as `http://localhost/callback`. Other redirect URLs need the desktop app's sign-in window.
- **The terminal is VS Code's.** A shell the app starts, and commands it runs from Project commands, open in VS Code's
  Terminal panel, with the active environment's variables. The app's own Terminal tab only says where the shell is.
- **Files, file search and Audio** have no icons in the left bar inside the app's tab: VS Code and the extension's own commands do these.
  The activity bar view has all three; its Files and Search open the app's own, for the project's code folder. A file
  opened from one of the app's pages, such as the Git page, still opens in the app's editor.
- **Meetings** can't be recorded, played or written down here, as VS Code gives extensions neither the microphone nor the computer's sound.
  **Meeting notes** (in *Work*) takes a transcript file or pasted text instead, and the desktop app's transcripts when both share their data.
- **Menus:** the app's menu bar isn't shown. Its commands are in the app's own palette (⌘K / Ctrl+K).
- **Messages and confirmations** that the desktop app shows as pop-ups appear as VS Code notifications and dialogs.
- **Shared data.** By default the extension uses the desktop app's own data folder, so both show the same projects,
  history, accounts and settings (`host/desktop.js`). Secrets stay sealed the desktop app's way, with its key:
  on macOS, VS Code asks the Keychain for it once (choose **Allow**; **Always Allow** would let any program read
  it without asking) and keeps it in its SecretStorage; on Windows it is read with DPAPI.
  - Before sharing, the extension checks that the key opens every secret already saved. If it can't (no desktop app,
    no key yet, the Keychain said no, Linux), it uses its own data instead and says why. It never shares with a key
    that doesn't fit, as that would wipe the desktop app's secrets.
  - Both can be open: each shows what the other saves, and changes made in both are merged. If both change the same
    field at the same moment, each says which item it was and keeps its own version. This needs a desktop app from
    December 23, 2026 or later; an older one overwrites what the extension saved while it was open.
  - Quitting VS Code leaves the desktop app's `mcp.json` (its MCP server's address and token) in place.
  - With `apiWorkbench.dataFolder` set to `extension`, data stays in the extension's own storage. Move it with the
    app's backup: export in one, restore in the other. Secrets in a backup are re-sealed with the extension's key.
- **The app's editor tab isn't restored** after VS Code restarts: run **API Workbench: Open** again. The requests and pages open in it
  come back, and those closed earlier are in its tab history (the clock at the end of its tabs, or Ctrl+Alt+H / ⌃⌥H).
- **Updates** come through VS Code, so the app's Settings has no Updates section here.
- **Keyboard:** ⌘W / Ctrl+W closes the VS Code tab, not the app's request tab. Keys for new and open file, searching in files, the
  terminal and the sidebar's views are VS Code's.
- **MCP:** if the desktop app's MCP server is also running on the same port, pick another port in one of them.
  With shared data both read the same MCP setting, so run the MCP server from one of them only.

## Developing

```bash
npm install
npm test            # host-side tests with a fake vscode API (node:test)
```

Press **F5** in VS Code ("Run API Workbench extension") to open a window with the extension loaded.

```bash
npm run package     # builds api-workbench-vscode-<version>.vsix
```

Install the `.vsix` from the Extensions view (**⋯ → Install from VSIX…**).

### Releasing

`.github/workflows/publish.yml` publishes to the Marketplace with Trusted Publishing, so no access token is stored
anywhere. Once, on the publisher's **Trusted Publishing** page (marketplace.visualstudio.com/manage), create a policy
with repository owner `sgadd1805`, repository `api-workbench-vscode-repo`, workflow `publish.yml` and no environment.

Then, for each release, raise `version` in `package.json`, add it to `CHANGELOG.md`, commit, and push a matching tag:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The workflow installs, runs the tests, checks the tag matches the version and publishes. It can also be run from the
repository's **Actions** tab.
