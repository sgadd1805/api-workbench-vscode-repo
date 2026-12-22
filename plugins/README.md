# Single-feature plugins

Seven small VS Code plugins, each one feature of [API Workbench](https://github.com/sgadd1805/api_workbench) in VS Code's own editor, sidebar and Command Palette. The extension in the parent folder shows the whole app in a tab; these work without it, and beside it.

| Plugin | What it does |
|---|---|
| [Dev Tools](devtools) | JWT, Base64, JSON, XML, hashes, timestamps and cURL on the selected text |
| [OpenAPI](openapi) | Mock server from a spec; breaking changes since a git revision |
| [Logs](logs) | Errors grouped by cause; follow and search logs over SSH, Kubernetes and Docker |
| [Postgres (Read-Only)](postgres) | SQL from the editor that can't change data; compare results |
| [Traces](traces) | Local OpenTelemetry receiver with a waterfall |
| [Actuator](actuator) | Health, endpoints, environment and log levels of Spring Boot apps |
| [Proxy](proxy) | Record, pause, edit and replay HTTP(S) traffic |

They keep their own settings and don't read the app's data.

## Developing

```bash
npm install
npm test               # logic, against real servers and a Postgres in WebAssembly
npm run test:vscode    # installs the packaged plugins in a real VS Code: VSCODE=/path/to/code
npm run package        # out/<name>-<version>.vsix
```

- `<plugin>/src/extension.mjs` is the VS Code side. The other file in `src/` is the logic, which doesn't need VS Code.
- The work is done by the app's own modules, from the `api-workbench` package pinned in `package.json`. `build.mjs` bundles only the ones a plugin uses. To take a newer app version, change the commit there and run `npm install`.
- `shared/vs.mjs` holds what the plugins have in common.
