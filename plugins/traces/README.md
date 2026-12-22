# Workbench Traces

See what one request does inside your app: a local OpenTelemetry receiver, with each trace drawn as a waterfall.

1. Run **Open Traced Terminal**. It starts the receiver and opens a terminal with the exporter settings in place.
2. Start your app there, with its OpenTelemetry agent or SDK, and send it a request.
3. Click the trace in the **Traces** view. Database calls, outgoing HTTP calls and errors are marked; click a span for its attributes and stack trace.

The app needs OpenTelemetry in it. For Java that is `-javaagent:opentelemetry-javaagent.jar`. To set an app up elsewhere, use **Copy Exporter Settings**.

It takes OTLP over HTTP (port 4318) and gRPC (4317), from this computer only. The newest 500 traces are kept, in memory; metrics and logs are accepted and dropped.
