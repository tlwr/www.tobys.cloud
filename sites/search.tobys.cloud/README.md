# search.tobys.cloud

Full-text search of the public posts on [www.toby.codes](https://www.toby.codes).
The index lives in [Turbopuffer](https://turbopuffer.com), namespace
`tobys-cloud-documents`, region `gcp-europe-west1` (Belgium). Ranking is BM25,
with the title weighted above the body. Styles come from
[assets.tobys.cloud](https://assets.tobys.cloud).

Drafts are omitted. The indexer reads the same `POSTS` KV namespace as
www.toby.codes and does not write to it. There is no public export of the index.

Two Workers share this directory:

| Worker | Script | Reachable at | Turbopuffer key |
| --- | --- | --- | --- |
| Requests | `search` | search.tobys.cloud | read-only |
| Indexer | `search-index` | cron only, hourly | read, write, and admin |

The request Worker only queries. The indexer has no hostname. It reads `POSTS`
and writes the namespace when the cron runs.

## Secrets

Do not commit these. The binding name is `TURBOPUFFER_API_KEY` on both
Workers; the values are different keys. From this directory:

```bash
printf '%s' "$TURBOPUFFER_READ_KEY" | npx wrangler secret put TURBOPUFFER_API_KEY
printf '%s' "$TURBOPUFFER_MGMT_KEY" | npx wrangler secret put TURBOPUFFER_API_KEY --config wrangler.index.toml
```

`wrangler secret put` trims a trailing newline, so pass the value with `printf`.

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

After the first deploy, create the Workers Issues automation for each script
name (`search` and `search-index`, not the hostnames):

```bash
cf observability issues automations create \
  --name "Issue notification" \
  --enabled \
  --policy-id 0b44618908ee470e81b40cb13a9a24c4 \
  --service search \
  --after-occurrences 1
cf observability issues automations create \
  --name "Issue notification" \
  --enabled \
  --policy-id 0b44618908ee470e81b40cb13a9a24c4 \
  --service search-index \
  --after-occurrences 1
```
