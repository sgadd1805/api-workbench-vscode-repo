# Workbench Dev Tools

Small conversions on the text you select, without leaving the editor. With nothing selected, they work on the whole file; with several cursors, on each selection. Nothing is sent anywhere.

Right-click → **Dev Tools**, or run **Workbench Dev Tools: Transform Selection…** from the Command Palette:

- **Base64 and URL** encode and decode. Base64 that holds binary data is refused rather than turned into garbage.
- **JSON** format, minify, sort keys, escape and unescape. Errors name the line and column.
- **XML** format. **Lines**: remove blank or duplicate ones, reverse.
- **Decode JWT**: header, payload and whether it has expired. The signature isn't checked.
- **Hash Selection**: SHA-256, SHA-512, SHA-1, MD5, and HMAC with a key.
- **Convert Timestamp**: between Unix seconds, milliseconds and ISO 8601.
- **Query JSON with JSONPath**, such as `$.items[?(@.price < 10)].id`.
- **Compare JSON with Clipboard**: the changed fields by path, key order ignored.
- **Convert cURL to Code**: fetch, axios, Python, Java or C#.
- **Insert Generated Value**: UUIDs, dates, names, emails, numbers; a different one at each cursor.

Hold the pointer over a JWT or a Unix timestamp to see what it says (`workbenchDevtools.hovers` turns this off).
