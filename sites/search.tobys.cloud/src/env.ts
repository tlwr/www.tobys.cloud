export type TurbopufferEnv = {
  TURBOPUFFER_API_KEY?: string;
  TURBOPUFFER_REGION: string;
  TURBOPUFFER_NAMESPACE: string;
};

/** Request worker. Its API key is read-only. */
export type Env = TurbopufferEnv;

/** Indexer. Its API key can write and administer the namespace. */
export type IndexEnv = TurbopufferEnv & {
  /** Same namespace as www.toby.codes. This worker only reads it. */
  POSTS: KVNamespace;
};

export const PUBLIC_SITE = "www.toby.codes";
export const PUBLIC_ORIGIN = "https://www.toby.codes";

export function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
