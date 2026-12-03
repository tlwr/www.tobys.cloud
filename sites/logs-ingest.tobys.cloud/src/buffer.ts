import { DurableObject } from "cloudflare:workers";
import { turbopufferEnv, type Env } from "./env";
import { upsertLogs } from "./turbopuffer";

/**
 * One object for the whole namespace. Every export joins the same batch.
 * This account's volume is one buffer; splitting it would make the writes smaller.
 */
export const BUFFER_NAME = "worker-logs";

/** Western Europe, the hint closest to the Belgium turbopuffer cluster. */
export const BUFFER_LOCATION = "weur" as const;

/** Flush once this many rows are waiting. */
export const BATCH_SIZE = 200;

/** Flush a smaller batch this long after the first row of the batch arrived. */
export const FLUSH_DELAY_MS = 5_000;

type Pending = { seq: number; doc_id: string; row: string };

export class LogBuffer extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS pending (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id TEXT NOT NULL UNIQUE,
          row TEXT NOT NULL
        )
      `);
    });
  }

  async enqueue(rows: Record<string, unknown>[]): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) {
        if (typeof row.id !== "string" || row.id.length === 0) continue;
        this.ctx.storage.sql.exec(
          `INSERT INTO pending (doc_id, row) VALUES (?, ?)
           ON CONFLICT(doc_id) DO UPDATE SET row = excluded.row`,
          row.id,
          JSON.stringify(row),
        );
      }
    });
    if (this.count() === 0) return;
    // Arm the alarm before any network call so a crash still retries the flush.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_DELAY_MS);
    }
    if (this.count() >= BATCH_SIZE) {
      await this.flush();
    }
  }

  async alarm(): Promise<void> {
    await this.flush();
  }

  private count(): number {
    return this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM pending").one().n;
  }

  private async flush(): Promise<void> {
    for (;;) {
      const batch = this.ctx.storage.sql
        .exec<Pending>("SELECT seq, doc_id, row FROM pending ORDER BY seq LIMIT ?", BATCH_SIZE)
        .toArray();
      if (batch.length === 0) {
        await this.ctx.storage.deleteAlarm();
        return;
      }
      if ((await this.ctx.storage.getAlarm()) === null) {
        await this.ctx.storage.setAlarm(Date.now() + FLUSH_DELAY_MS);
      }
      const rows = batch.map((entry) => JSON.parse(entry.row) as Record<string, unknown>);
      await upsertLogs(turbopufferEnv(this.env), rows);
      const last = batch[batch.length - 1];
      if (!last) return;
      this.ctx.storage.sql.exec("DELETE FROM pending WHERE seq <= ?", last.seq);
    }
  }
}
