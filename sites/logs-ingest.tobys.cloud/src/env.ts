import type { LogBuffer } from "./buffer";

export type TurbopufferEnv = {
  TURBOPUFFER_API_KEY?: string;
  TURBOPUFFER_REGION: string;
  TURBOPUFFER_NAMESPACE: string;
};

export type Env = {
  INGEST_TOKEN?: string;
  TURBOPUFFER_API_KEY?: string;
  TURBOPUFFER_REGION?: string;
  TURBOPUFFER_NAMESPACE?: string;
  RETENTION_DAYS?: string;
  LOG_BUFFER: DurableObjectNamespace<LogBuffer>;
};

export const DEFAULT_REGION = "gcp-europe-west1";
export const DEFAULT_NAMESPACE = "worker-logs";
export const DEFAULT_RETENTION_DAYS = 30;

/** Worker script name. Its own exported logs are dropped. */
export const SELF_SERVICE = "logs-ingest";

export function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function turbopufferEnv(env: Env): TurbopufferEnv {
  return {
    TURBOPUFFER_API_KEY: env.TURBOPUFFER_API_KEY,
    TURBOPUFFER_REGION: configured(env.TURBOPUFFER_REGION) ?? DEFAULT_REGION,
    TURBOPUFFER_NAMESPACE: configured(env.TURBOPUFFER_NAMESPACE) ?? DEFAULT_NAMESPACE,
  };
}

export function retentionDays(value: string | undefined): number {
  const trimmed = configured(value);
  if (!trimmed) return DEFAULT_RETENTION_DAYS;
  const days = Number(trimmed);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return DEFAULT_RETENTION_DAYS;
  return days;
}
