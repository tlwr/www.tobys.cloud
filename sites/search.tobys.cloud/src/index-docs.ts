import { parsePost } from "../../www.toby.codes/src/frontmatter";
import { documentFromMarkdown, type Document } from "./documents";
import { PUBLIC_SITE, type IndexEnv } from "./env";
import { listIndexedIds, writeDocuments } from "./turbopuffer";

export type IndexResult = {
  upserted: number;
  deleted: number;
};

/** Same key and slug rule as www.toby.codes. The colon keeps the index out of slug scans. */
const INDEX_KEY = "posts:index";
const SLUG_RX = /^[-_a-zA-Z0-9]+$/;

type IndexRow = { slug: string; visible: boolean };

function rowsFromIndex(raw: string): IndexRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("posts index is not json");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("posts" in parsed) ||
    !Array.isArray((parsed as { posts: unknown }).posts)
  ) {
    throw new Error("posts index is invalid");
  }
  const rows: IndexRow[] = [];
  for (const row of (parsed as { posts: unknown[] }).posts) {
    if (typeof row !== "object" || row === null || !("slug" in row)) {
      continue;
    }
    const slug = (row as { slug: unknown }).slug;
    if (typeof slug !== "string" || !SLUG_RX.test(slug)) {
      continue;
    }
    const visible = !("visible" in row) || (row as { visible: unknown }).visible !== false;
    rows.push({ slug, visible });
  }
  return rows;
}

async function listSlugKeys(kv: KVNamespace): Promise<string[]> {
  const slugs: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await kv.list(cursor ? { cursor } : undefined);
    for (const key of page.keys) {
      if (SLUG_RX.test(key.name)) {
        slugs.push(key.name);
      }
    }
    if (page.list_complete) {
      break;
    }
    cursor = page.cursor;
  }
  return slugs;
}

/**
 * Public posts only. Reads KV and does not write it. An empty result throws
 * before any Turbopuffer delete, so a missing binding cannot wipe the index.
 */
export async function indexDocuments(
  env: IndexEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<IndexResult> {
  const kv = env.POSTS;
  const indexed = await kv.get(INDEX_KEY);
  const rows = indexed === null
    ? await Promise.all(
        (await listSlugKeys(kv)).map(async (slug) => {
          const raw = await kv.get(slug);
          if (raw === null) {
            return null;
          }
          return { slug, visible: parsePost(raw).frontmatter.visible };
        }),
      )
    : rowsFromIndex(indexed);

  const documents: Document[] = [];
  for (const row of rows) {
    if (!row?.visible) {
      continue;
    }
    const raw = await kv.get(row.slug);
    if (raw === null) {
      continue;
    }
    const post = parsePost(raw);
    if (!post.frontmatter.visible) {
      continue;
    }
    documents.push(documentFromMarkdown(row.slug, post.body, row.slug.replace(/-/g, " ")));
  }
  if (documents.length === 0) {
    throw new Error("no public documents in the posts namespace");
  }

  const current = await listIndexedIds(env, PUBLIC_SITE, fetchImpl);
  if (current === null) {
    throw new Error("could not list the current index");
  }
  const keep = new Set(documents.map((document) => document.id));
  const deleteIds = current.filter((id) => !keep.has(id));
  await writeDocuments(env, documents, deleteIds, fetchImpl);
  return { upserted: documents.length, deleted: deleteIds.length };
}
