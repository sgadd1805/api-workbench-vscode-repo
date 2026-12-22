# Workbench OpenAPI

For OpenAPI 3 and Swagger 2 files, in YAML or JSON.

## Mock server

Right-click a spec → **Start Mock Server**. It answers on this computer with the spec's examples, or values made from its schemas.

- **It remembers:** what a client POSTs, a later GET returns; PUT, PATCH and DELETE work too. `workbenchOpenapi.stateful` turns this off.
- **Choose an answer:** click an operation in the **Mock Servers** view to make it return any status, an empty body, a dropped connection, or nothing at all. One call can ask for a status with the header `X-Mock-Status: 503`.
- **Set Faults:** fail a share of requests, fail the first calls and then succeed, or slow every answer down.
- **Saving the spec** updates the running mock. **Show Requests** lists what came in.

## Breaking changes

**Find Breaking Changes…** compares the file with a branch, tag or commit: removed operations and fields, new required parameters, narrowed types and enums. You get a report, and the breaking ones appear in the Problems panel.

It needs git, and runs only in folders you trust.
