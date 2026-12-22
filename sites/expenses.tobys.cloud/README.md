# expenses.tobys.cloud

House ledger. `/expenses` lists recent rows. `/expenses/new` adds one. `/reports` holds the year totals, the category totals, and the filter. `/admin` adds categories and people. Assistants use `https://expenses.tobys.cloud/mcp`.

Sign-in is auth.tobys.cloud. `expenses:read` opens the site and the connector. `expenses:write` adds expenses, categories, and people. A write grant also opens the site. The access token carries scope `expenses`, and `expenses:write` only when the account has that permission.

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
