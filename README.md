# API Workbench for VS Code

[API Workbench](https://github.com/sgadd1805/api_workbench) inside VS Code: build, send and debug HTTP,
GraphQL, gRPC, WebSocket and Server-Sent Events requests against your own services, in an editor tab.

**Command Palette (⇧⌘P / Ctrl+Shift+P):**

| Command | What it does |
|---|---|
| **API Workbench: Open** | Opens the app in an editor tab. |
| **API Workbench: Open Tools** | Opens the Tools window (JWT, Base64, JSON, diff, hashes, …) beside it. |
| **API Workbench: Open Notes** | Opens Notes beside the app. |
| **API Workbench: Show Data Folder** | Reveals where the extension keeps its projects and history. |

## How it works

This project doesn't copy the app. It depends on the `api-workbench` package, pinned to a commit in
`package.json`, and runs the app's own code:

- **Pages:** the app's `index.html`, `tools.html`, `notes.html` and `logs.html` load unchanged in webview
  panels (`host/panels.js`).
  - A `<base>` points at the package, so its ES modules, styles and assets load as they are.
  - Each page keeps its own Content-Security-Policy, with the webview's resource origin in place of `'self'`.
- **The bridge:** `webview/bridge.js` stands in for Electron's `ipcRenderer`. Then the app's own `preload.js`
  runs unchanged and builds `window.electronAPI`, so the UI calls the backend exactly as in the desktop app.
- **The backend:** the app's `main/*.js` modules run in the extension host and register on `host/ipc.js` instead
  of Electron's `ipcMain` (`host/backend.js`). Requests, gRPC, WebSockets, git, tasks, logs, the mock server,
  the proxy, OpenTelemetry and MCP all run from there.
- **Electron stand-in:** when those modules `require('electron')`, they get `host/electron.js`:

  | Electron | VS Code |
  |---|---|
  | `app.getPath('userData')` | the extension's global storage folder |
  | `dialog` | `vscode.window.showOpenDialog` / `showSaveDialog` |
  | `shell` | `vscode.env.openExternal`, Reveal in Finder / Explorer |
  | `safeStorage` | AES-256-GCM, with the key in VS Code's SecretStorage (the OS keychain) |
  | `BrowserWindow` for app pages | a webview panel |

To update to a newer version of the app, change the commit in `package.json` and run `npm install`.

## Differences from the desktop app

- **No login window.** The desktop app's Session → Login opens a real browser window and copies its cookies;
  VS Code has nothing like it. Sign in in your browser and paste the cookie or token into the project.
  The login window's network capture and **Investigate** aren't available either; **Import HAR…** still works.
- **Separate data.** Projects, history and settings live in the extension's own storage (**Show Data Folder**),
  not the desktop app's. Move them with the app's backup: export in one, restore in the other.
  Secrets in a backup are re-sealed with the extension's key.
- **Open tabs aren't restored** after VS Code restarts: run **API Workbench: Open** again.
- **Keyboard:** ⌘W / Ctrl+W closes the VS Code tab, not the app's request tab.
- **MCP:** if the desktop app's MCP server is also running on the same port, pick another port in one of them.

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
