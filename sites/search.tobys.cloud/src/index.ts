import { servePwaAsset } from "@tobys/ui";
import { configured, type Env } from "./env";
import { PWA_ASSETS } from "./pwa-assets";
import { page } from "./page";
import { searchDocuments, TurbopufferError } from "./turbopuffer";

const MAX_QUERY = 200;

function text(status: number, body: string, type = "text/plain; charset=utf-8"): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": type,
      "cache-control": "private, no-store",
    },
  });
}

function html(status: number, body: string): Response {
  return text(status, body, "text/html; charset=utf-8");
}

function json(status: number, body: unknown): Response {
  return text(status, JSON.stringify(body), "application/json; charset=utf-8");
}

function failureMessage(error: unknown): string {
  if (error instanceof TurbopufferError && error.status === 0) {
    return "Search is not configured.";
  }
  return "Search failed.";
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    const pwa = servePwaAsset(pathname, request.method, PWA_ASSETS);
    if (pwa) {
      return pwa;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(404, "Not found");
    }

    if (pathname === "/health") {
      return text(200, "healthy");
    }

    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n", {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
    }

    if (pathname !== "/" && pathname !== "/search") {
      return text(404, "Not found");
    }

    const query = (url.searchParams.get("q") ?? "").trim();
    if (query.length > MAX_QUERY) {
      if (pathname === "/search") {
        return json(400, { error: "query is too long" });
      }
      return html(400, page({ query: query.slice(0, MAX_QUERY), hits: null, error: "Query is too long." }));
    }

    if (!query) {
      if (pathname === "/search") {
        return json(400, { error: "missing query" });
      }
      return html(200, page({ query: "", hits: null, error: null }));
    }

    if (!configured(env.TURBOPUFFER_API_KEY)) {
      if (pathname === "/search") {
        return json(503, { error: "not configured" });
      }
      return html(503, page({ query, hits: null, error: "Search is not configured." }));
    }

    try {
      const hits = await searchDocuments(env, query);
      if (pathname === "/search") {
        return json(200, {
          query,
          hits: hits.map((hit) => ({
            title: hit.title,
            url: hit.url,
            excerpt: hit.excerpt,
          })),
        });
      }
      return html(200, page({ query, hits, error: null }));
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "search failed",
          status: error instanceof TurbopufferError ? error.status : 0,
        }),
      );
      const message = failureMessage(error);
      if (pathname === "/search") {
        return json(502, { error: "search failed" });
      }
      return html(502, page({ query, hits: null, error: message }));
    }
  },
};

export default worker;
