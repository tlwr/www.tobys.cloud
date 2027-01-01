# expenses.tobys.cloud

House ledger. `/expenses` lists recent rows. `/expenses/new` adds one. `/reports` holds the year totals, the tag totals, and the filter. `/admin` adds people and tags. Assistants use `https://expenses.tobys.cloud/mcp`.

Sign-in is auth.tobys.cloud. `expenses:read` opens the site and the connector. `expenses:write` adds expenses, people, and tags. A write grant also opens the site. The access token carries scope `expenses`, and `expenses:write` only when the account has that permission.

A tag is lowercase kebab-case, such as `kitchen` or `roof-repair`. Tags are created on their own, and an expense may have several. Names that are not already tags are rejected. Tag totals overlap: an expense with two tags is counted under each. A long expense name is clipped to 48 characters on the list, with the full name on hover. Copying the row keeps the full name.

Each expense has a `metadata` map of Kubernetes-style labels to strings. Existing rows read as `{}`. Expected keys are `source` (`synci`, `ing-csv`, `manual`), `synci.io/transaction-id`, and `synci.io/account-id`. `add_expense` accepts metadata. `update_expense` merge-patches it: a null value deletes that key. `list_expenses` accepts a `selector` such as `source=synci`. A second row with the same `source` and `synci.io/transaction-id` is rejected. The expense page shows metadata as a read-only table.

The expenses list has a bar chart of the same filter. Drag across the bars to set the dates. Each bar is a day, a week, or a month, depending on the span. Hovering a bar shows the total, the number of expenses, and the tags.

The date is the day the row was logged. Amounts are stored as euro cents. Overdracht is the settled flag.

`AUTH_JWT_SECRET` is the same Worker secret as the other first-party sites. It is not in git.

The Uitgaven import is not in git. Keep that SQL outside the repository, at `~/.local/share/tobys-cloud/expenses-seed.sql`, and load the local database with `npm run db:import:local`.

```
npm test
npm run db:import:local
npm run dev
```

Local sign-in uses auth on port 8788. `npm run dev` serves this site on port 8787. Copy `AUTH_JWT_SECRET` from auth's `.dev.vars`. The remote database stays empty until that same outside file is applied deliberately.

After the first deploy, create the Issues automation for script name `expenses`, and disable Browser Integrity Check for `expenses.tobys.cloud` the same way as erg. Deploy auth.tobys.cloud before this site so the new permissions and the MCP resource exist.
