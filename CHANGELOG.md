# Changelog

## Unreleased

- API Workbench's tabs use VS Code's color theme and fonts, high contrast included, and change with them. For the
  app's own dark or light look, set `apiWorkbench.theme` to `app`.
- Fixed: **Tools** in the side panel was blank.
- Fits narrow tabs: buttons and tabs wrap instead of being cut off, the method, URL and Send share a line, and the
  request and response stack when there's no room side by side.
- The activity bar view groups its actions, and shows **Stop Recording** while recording.

## 0.1.1

- A shorter Marketplace description; the full documentation stays in the repository's README.

## 0.1.0

First release.

- API Workbench in a VS Code tab: build, send and debug HTTP, GraphQL, gRPC, WebSocket and Server-Sent Events
  requests, with its Tools and Notes windows beside it.
- Shares the desktop app's projects, history, accounts and settings (macOS and Windows), or keeps its own.
- Record Audio: records the microphone to a file with ffmpeg or sox.
- Text as sound: Play Text as Sound, Save Text as Audio and Decode Audio Message, in audiomodem.py's format.
