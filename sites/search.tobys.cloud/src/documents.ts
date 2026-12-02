import { PUBLIC_ORIGIN, PUBLIC_SITE } from "./env";

/** Turbopuffer document ids are at most 64 bytes. */
export const MAX_ID_BYTES = 64;

export type Document = {
  id: string;
  title: string;
  text: string;
  url: string;
  site: string;
  excerpt: string;
};

export function titleFromMarkdown(markdown: string, fallback: string): string {
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("# "));
  const title = line?.slice(2).trim();
  return title || fallback;
}

export function excerptFromMarkdown(markdown: string): string {
  const withoutTitle = markdown.replace(/^#[^\n]*\n+/, "");
  const plain = withoutTitle
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[#>*_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= 240) {
    return plain;
  }
  return `${plain.slice(0, 237).trimEnd()}…`;
}

export function documentFromMarkdown(
  slug: string,
  markdown: string,
  fallbackTitle: string,
): Document {
  const idBytes = new TextEncoder().encode(slug).byteLength;
  if (idBytes > MAX_ID_BYTES) {
    throw new Error(`slug ${slug} is ${idBytes} bytes; the limit is ${MAX_ID_BYTES}`);
  }
  return {
    id: slug,
    title: titleFromMarkdown(markdown, fallbackTitle),
    text: markdown.slice(0, 500_000),
    url: `${PUBLIC_ORIGIN}/posts/${slug}`,
    site: PUBLIC_SITE,
    excerpt: excerptFromMarkdown(markdown),
  };
}

export function isPublicPostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === PUBLIC_SITE &&
      parsed.pathname.startsWith("/posts/")
    );
  } catch {
    return false;
  }
}
