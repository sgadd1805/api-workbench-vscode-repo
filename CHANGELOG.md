# Changelog

## 0.2.0

- Updated to the latest API Workbench (7ffc026), with its new debugging tools:
  - File bodies: send a file as the body, or as parts of a multipart form.
  - History: send a past request again with one change.
  - Fuzz from spec: send edge-case values to each operation in an OpenAPI spec and list the problems.
  - The mock server can keep state, with Reset and a view of what it has stored.
  - Runner breakpoints: pause before a request, step through, and change values before sending.

## 0.1.1

- A shorter Marketplace description; the full documentation stays in the repository's README.

## 0.1.0

First release.

- API Workbench in a VS Code tab: build, send and debug HTTP, GraphQL, gRPC, WebSocket and Server-Sent Events
  requests, with its Tools and Notes windows beside it.
- Shares the desktop app's projects, history, accounts and settings (macOS and Windows), or keeps its own.
- Record Audio: records the microphone to a file with ffmpeg or sox.
- Text as sound: Play Text as Sound, Save Text as Audio and Decode Audio Message, in audiomodem.py's format.
