# Workbench Logs

## Errors by cause

Open a log and run **Group Errors by Cause** (also in the Explorer's menu, for `.log` and `.gz` files). Thousands of error lines become a short list: each entry is an exception and the first line of your own code behind it, with its count. Click *First* or *Last* to go to that line.

- `workbenchLogs.packages`: your own packages, such as `com.example.orders`. Without it, anything that isn't a known library counts as yours.
- `workbenchLogs.idPattern`: finds record ids, such as `order (\d+)`, so each cause lists the records it hit.
- `workbenchLogs.patterns`: more text to count as an error.

Java, Kotlin and Node stack traces are understood, and logs with one JSON object per line.

## Logs that live elsewhere

**Add Log Source…** takes a file on a server (SSH), a Kubernetes deployment or pod, a Docker container, or local files.

- **Follow Log** streams it to the Output panel. **Group Errors of Followed Log** groups what has come in.
- **Search Log Sources…** searches one or all of them, rotated `.gz` files included.

These use your own `ssh`, `kubectl` and `docker`, with the keys and sign-ins they already have. Never a password. Sources are kept in your user settings, so a folder you open can't add one.
