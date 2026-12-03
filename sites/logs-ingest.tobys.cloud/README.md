# logs-ingest.tobys.cloud

Receives [Workers Observability](https://developers.cloudflare.com/workers/observability/opentelemetry-export/)
OpenTelemetry log exports and writes one row per log record to
[Turbopuffer](https://turbopuffer.com).

| | |
| --- | --- |
| Worker | `logs-ingest` |
| Route | `POST /v1/logs` on logs-ingest.tobys.cloud |
| Namespace | `worker-logs` (`TURBOPUFFER_NAMESPACE`) |
| Region | `gcp-europe-west1` (Belgium), same cluster as search |
| Retention | cron `0 3 * * *` UTC (04:00 or 05:00 Europe/Amsterdam) deletes rows with `timestamp` older than `RETENTION_DAYS` (default 30) |
| Batching | one Durable Object, flushed at 200 rows or after 5 seconds |

The request Worker is placed in `gcp:europe-west1`, next to that cluster.
`gcp-us-central1` is compute-constrained; do not use it.

Live exports are gzip-compressed even when `Content-Type` is `application/json`
(the body starts with `1f 8b`). The destination preflight is plain JSON. Both
are accepted. An empty `{"resourceLogs":[]}` returns `200 {}` and does not write.

Rows are stored in the `LogBuffer` Durable Object before the request returns 200.
The object flushes one turbopuffer `upsert_rows` at 200 rows, or 5 seconds after
the first row in the batch. A failed flush stays in the object and the alarm
retries it. Document ids are stable, so a repeated upsert overwrites the same row.
The object is created with location hint `weur`, next to the Belgium cluster.

This worker does not export its own logs. A destination pointed at itself would
loop. Records whose service is `logs-ingest` are dropped if they arrive anyway.
Workers Issues (`[observability.issues]`) stay on, same as the other sites.

Query-string values, secret-shaped tokens, emails, and client IPs are scrubbed
again here. Cloudflare already redacts query values before export. Cookie,
authorization, and set-cookie headers are dropped, along with any header that
is not `accept`, `accept-encoding`, `accept-language`, `content-type`,
`referer`, or `cf-ray`.

## Secrets

Do not commit these. From this directory:

```bash
printf '%s' "$INGEST_TOKEN" | npx wrangler secret put INGEST_TOKEN
printf '%s' "$TURBOPUFFER_LOGS_KEY" | npx wrangler secret put TURBOPUFFER_API_KEY
```

`wrangler secret put` trims a trailing newline, so pass the value with `printf`.

`INGEST_TOKEN` is the bearer the Observability destination sends.

`TURBOPUFFER_API_KEY` is a dedicated write key that can upsert and delete
documents in `worker-logs`. It is not the search read key and not the search
management key.

## Develop

```bash
npm ci
npm test
npm run dev
```

## Deploy

```bash
npm run deploy
```

Deploy creates the custom domain `logs-ingest.tobys.cloud` and the zone route.
The zone route is required because page-404's `*.tobys.cloud/*` route would
otherwise win. Do not add `[observability.logs]` to this worker.

After the first deploy, create the Workers Issues automation for the script
name (`logs-ingest`, not the hostname):

```bash
cf observability issues automations create \
  --name "Issue notification" \
  --enabled \
  --policy-id 0b44618908ee470e81b40cb13a9a24c4 \
  --service logs-ingest \
  --after-occurrences 1
```

## Enabling export on another site

Point a Workers Observability destination named `logs-ingest` at
`https://logs-ingest.tobys.cloud/v1/logs` with `INGEST_TOKEN`, then add this
to that site's `wrangler.toml` and redeploy. Do not add it to the logs-ingest
Worker itself.

```toml
[observability]
enabled = true

[observability.logs]
enabled = true
destinations = ["logs-ingest"]
head_sampling_rate = 1
persist = false
invocation_logs = true
```
