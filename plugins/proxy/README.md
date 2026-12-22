# Workbench Proxy

See the HTTP requests a program makes, and what it gets back.

1. Run **Open Terminal Through Proxy** and start the program there. For a program elsewhere, set `127.0.0.1:8899` as its proxy.
2. Requests appear in the **Traffic** view. Click one to read it, or copy it as cURL.

- **Breakpoints:** add part of a URL to `workbenchProxy.breakpoints`, such as `POST /orders`. Matching requests wait until you forward, edit or drop them.
- **Serve Recorded Responses…** starts a local mock that answers as a recorded host did, to stand in for a service you can't run.
- **HTTPS:** without further setup only the host is shown. With `workbenchProxy.decryptHttps` on, the proxy decrypts it with its own certificate authority, made on this computer.
  - The terminal above makes Node, Python and curl trust it, in that terminal only.
  - For other programs, use **Export CA Certificate…** and trust it only where you need it. Anyone holding its key could read your HTTPS traffic, so the key is stored encrypted, with VS Code's secret storage.

The proxy listens on this computer only. Traffic, including any passwords and tokens in it, is kept in memory and gone when VS Code closes.
