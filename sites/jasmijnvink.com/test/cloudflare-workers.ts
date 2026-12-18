/** Vitest stand-in. Wrangler uses the real `cloudflare:workers` module. */
export class WorkerEntrypoint<E = unknown> {
  ctx!: ExecutionContext;
  env!: E;
}
