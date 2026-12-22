# Workbench Postgres (Read-Only)

Run SQL from the editor against Postgres, without being able to change anything.

1. **Add Connection…** in the Postgres view.
2. In a `.sql` file, press **Ctrl+Enter** (**Cmd+Enter** on macOS). It runs the selection, or the statement the cursor is in.

**Read-only is enforced by Postgres**: every query runs in a `READ ONLY` transaction that is rolled back. Only `SELECT`, `WITH`, `VALUES` and `TABLE` are accepted, one statement at a time, and functions that can act outside a transaction are refused. A login with read-only rights is still the strongest guard; the result says when yours has more.

- **Before and after a job:** *Keep to Compare*, run the query again later, then *Compare With Kept*: rows added, removed and changed, column by column.
- **Variables:** `WHERE id = {{orderId}}` asks for the value, or takes it from `workbenchPostgres.variables`. Values are sent beside the SQL, never inside it.
- **Save as CSV**, or open the result as JSON.

Passwords are kept in VS Code's secret storage. For short-lived ones, set `passwordCommand` on the connection, such as `aws rds generate-db-auth-token …`. Connections are kept in your user settings, so a folder you open can't add one.
