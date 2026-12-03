/** Vitest stand-in. Wrangler uses the real `cloudflare:workers` module. */
export class DurableObject<E = unknown> {
  ctx: DurableObjectState;
  env: E;

  constructor(ctx: DurableObjectState, env: E) {
    this.ctx = ctx;
    this.env = env;
  }
}
