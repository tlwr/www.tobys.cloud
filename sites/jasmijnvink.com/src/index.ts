import { originAllowed } from "@tobys/auth-client";
import { isStaticAssetPath } from "../../../packages/static-asset-path/index";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  getIsLoggedIn,
  handleAuthCallback,
  loginRedirect,
  logoutAndRedirect,
  requireAuth,
} from "./auth";
import {
  defaultPrivateCache,
  IMAGE_CACHE_CONTROL,
  PRIVATE_NO_STORE,
  pictureCacheTags,
  purgePublic,
  setPublicCache,
  uniqueTags,
} from "./cache";
import { applySecurityHeaders } from "./headers";
import type { Env } from "./env";
import { handleMcp, protectedResourceMetadata } from "./mcp";
import {
  flashHtml,
  homeHtml,
  layout,
  notFoundHtml,
  mcpHelpHtml,
  pictureEditHtml,
  pictureEditLinkHtml,
  pictureNewHtml,
  pictureShowHtml,
  picturesIndexHtml,
  sessionNavHtml,
  tagDeleteFormsHtml,
  tagNewHtml,
  tagShowHtml,
  tagsIndexHtml,
} from "./html";
import {
  deletePicture,
  getPicture,
  isValidPictureId,
  listPictures,
  nextPictureId,
  putPicture,
  r2KeyFor,
  validateImage,
  type Picture,
} from "./pictures";
import {
  createTag,
  deleteTag,
  getTagPictureIds,
  isValidTag,
  listTags,
  syncPictureTags,
} from "./tags";

export type { Env };

const app = new Hono<{ Bindings: Env; Variables: { cspNonce: string } }>();

const WWW_HOST = "www.jasmijnvink.com";

/**
 * www → apex. Workers Cache keys by path, not hostname, and is consulted
 * before the handler runs. A public 301 stored for `/` is served on the apex
 * as a redirect to itself. This response is uncacheable so the cached Site
 * entrypoint cannot store it either.
 */
function redirectWwwToApex(url: URL): Response | null {
  if (url.hostname !== WWW_HOST) {
    return null;
  }
  const target = new URL(url.href);
  target.hostname = "jasmijnvink.com";
  return new Response(null, {
    status: 301,
    headers: {
      Location: target.href,
      "Cache-Control": PRIVATE_NO_STORE,
    },
  });
}

app.use("*", async (c, next) => {
  const redirect = redirectWwwToApex(new URL(c.req.url));
  if (redirect) {
    return redirect;
  }
  await next();
});

const csrfCheck = csrf({
  origin: (origin, c) =>
    originAllowed("jvnl", origin, new URL(c.req.url).origin),
});
app.use("*", async (c, next) => {
  if (c.req.path === "/mcp") {
    await next();
    return;
  }
  return csrfCheck(c, next);
});
app.use("*", defaultPrivateCache);
app.use("*", async (c, next) => {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  c.set("cspNonce", nonce);
  await next();
  applySecurityHeaders(c, nonce);
});

type AppContext = Context<{
  Bindings: Env;
  Variables: { cspNonce: string };
}>;

function flashCookie(c: AppContext): {
  path: "/";
  httpOnly: true;
  secure: boolean;
  sameSite: "Lax";
} {
  return {
    path: "/",
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
  };
}

function setFlash(
  c: AppContext,
  flash: { notice?: string; alert?: string },
): void {
  setCookie(c, "flash", JSON.stringify(flash), {
    ...flashCookie(c),
    maxAge: 60,
  });
}

function takeFlash(c: AppContext): {
  notice?: string;
  alert?: string;
} {
  const raw = getCookie(c, "flash");
  if (!raw) {
    return {};
  }
  deleteCookie(c, "flash", flashCookie(c));
  try {
    const parsed = JSON.parse(raw) as { notice?: string; alert?: string };
    return {
      notice: typeof parsed.notice === "string" ? parsed.notice : undefined,
      alert: typeof parsed.alert === "string" ? parsed.alert : undefined,
    };
  } catch {
    return {};
  }
}

function asString(v: unknown): string {
  if (typeof v === "string") {
    return v;
  }
  if (Array.isArray(v) && typeof v[0] === "string") {
    return v[0];
  }
  return "";
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string");
  }
  if (typeof v === "string" && v) {
    return [v];
  }
  return [];
}

async function page(
  c: AppContext,
  body: string,
  extra: { title?: string } = {},
): Promise<Response> {
  const flash = takeFlash(c);
  return c.html(layout(body, { isLoggedIn: true, ...flash, ...extra }));
}

/** SVG is this origin. Sandbox stops a script when the file is opened directly. */
function lockImage(headers: Headers): void {
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
}

function publicPage(
  c: AppContext,
  body: string,
  extra: { title?: string; tags?: string[]; notfound?: boolean } = {},
): Response {
  setPublicCache(
    c,
    extra.tags ?? ["pictures"],
    extra.notfound ? "notfound" : "ok",
  );
  return c.html(layout(body, { title: extra.title }), extra.notfound ? 404 : 200);
}

app.get("/health", (c) => c.text("healthy"));

app.get("/.well-known/oauth-protected-resource", (c) =>
  c.json(protectedResourceMetadata(new URL(c.req.url).origin)),
);
app.get("/.well-known/oauth-protected-resource/mcp", (c) =>
  c.json(protectedResourceMetadata(new URL(c.req.url).origin)),
);
// Streamable HTTP clients GET this path. A login redirect aborts the connection.
app.use("/mcp", async (c, next) => {
  if (c.req.method !== "POST") {
    c.header("Allow", "POST");
    return c.text("Method not allowed", 405);
  }
  await next();
});
app.post("/mcp", handleMcp);

app.get("/beheer/chatgpt", (c) => c.redirect("/beheer/mcp", 301));

app.get("/beheer/mcp", requireAuth, async (c) => {
  c.header("Cache-Control", PRIVATE_NO_STORE);
  return page(c, mcpHelpHtml(), { title: "MCP" });
});

app.get("/session-nav", async (c) => {
  c.header("Cache-Control", PRIVATE_NO_STORE);
  const flash = flashHtml(takeFlash(c));
  const oob = flash
    ? `<div id="session-flash" hx-swap-oob="true">${flash}</div>`
    : "";
  const isLoggedIn = await getIsLoggedIn(c);
  return c.html(`${oob}${isLoggedIn ? sessionNavHtml() : ""}`);
});

app.get("/session-page", async (c) => {
  c.header("Cache-Control", PRIVATE_NO_STORE);
  if (!(await getIsLoggedIn(c))) {
    return c.html("");
  }
  const headerUrl = c.req.header("HX-Current-URL");
  let path = c.req.query("path") ?? "";
  if (!path && headerUrl) {
    try {
      path = new URL(headerUrl).pathname;
    } catch {
      path = "";
    }
  }
  const pictureMatch = /^\/pictures\/(\d+)$/.exec(path);
  if (pictureMatch) {
    const picture = await getPicture(c.env.PICTURES, pictureMatch[1]);
    if (!picture) {
      return c.html("");
    }
    return c.html(pictureEditLinkHtml(picture.id));
  }
  if (path === "/tags") {
    const tags = await listTags(c.env.TAGS);
    return c.html(tagDeleteFormsHtml(tags));
  }
  return c.html("");
});

app.get("/", async (c) => {
  const all = await listPictures(c.env.PICTURES, { includeHidden: false });
  return publicPage(c, homeHtml(all.slice(0, 3)), { tags: ["pictures"] });
});

app.get("/random", async (c) => {
  c.header("Cache-Control", PRIVATE_NO_STORE);
  const visible = await listPictures(c.env.PICTURES, { includeHidden: false });
  if (visible.length === 0) {
    setFlash(c, { notice: "Geen beelden beschikbaar" });
    return c.redirect("/");
  }
  const pick = visible[Math.floor(Math.random() * visible.length)];
  return c.redirect(`/pictures/${pick.id}`);
});

app.get("/inloggen", (c) => loginRedirect(c));
app.get("/auth/callback", (c) => handleAuthCallback(c));
app.get("/uitloggen", (c) => {
  c.header("Allow", "POST");
  return c.text("Method not allowed", 405);
});
app.post("/uitloggen", (c) => logoutAndRedirect(c));

app.get("/tags", async (c) => {
  const tags = await listTags(c.env.TAGS);
  return publicPage(c, tagsIndexHtml(tags), { tags: ["pictures", "tags"] });
});

app.get("/tags/new", requireAuth, async (c) => {
  return page(c, tagNewHtml(), { title: "Tag aanmaken" });
});

app.post("/tags", requireAuth, async (c) => {
  const body = await c.req.parseBody();
  const id = asString(body.id).trim().toLowerCase();
  const result = await createTag(c.env.TAGS, id);
  if (!result.ok) {
    const errors =
      result.reason === "exists"
        ? ["Tag bestaat al"]
        : ["Tag naam must be kebab-case"];
    return page(c, tagNewHtml({ id, errors }), { title: "Tag aanmaken" });
  }
  await purgePublic(c, ["pictures", "tags", `tag-${id}`]);
  return c.redirect("/tags");
});

app.post("/tags/:tag/delete", requireAuth, async (c) => {
  const tag = (c.req.param("tag") ?? "").toLowerCase();
  const result = await deleteTag(c.env.PICTURES, c.env.TAGS, tag);
  if (!result.ok) {
    return c.html(layout(notFoundHtml(), { isLoggedIn: true }), 404);
  }
  await purgePublic(c, ["pictures", "tags", `tag-${tag}`]);
  return c.redirect("/tags");
});

app.get("/tags/:tag", async (c) => {
  const tag = (c.req.param("tag") ?? "").toLowerCase();
  if (!isValidTag(tag)) {
    return publicPage(c, notFoundHtml(), {
      tags: ["pictures"],
      notfound: true,
    });
  }
  const ids = await getTagPictureIds(c.env.TAGS, tag);
  if (ids === null) {
    return publicPage(c, notFoundHtml(), {
      tags: [`tag-${tag}`],
      notfound: true,
    });
  }
  const known = await listPictures(c.env.PICTURES, { includeHidden: true });
  const byId = new Map(known.map((p) => [p.id, p]));
  const pictures: Picture[] = [];
  for (const id of ids) {
    const p = byId.get(id);
    if (!p || !p.visible) {
      continue;
    }
    pictures.push(p);
  }
  pictures.sort((a, b) => Number(b.id) - Number(a.id));
  return publicPage(c, tagShowHtml(tag, pictures), {
    tags: ["pictures", `tag-${tag}`],
  });
});

app.get("/pictures", async (c) => {
  const pictures = await listPictures(c.env.PICTURES, {
    includeHidden: false,
  });
  return publicPage(c, picturesIndexHtml(pictures), { tags: ["pictures"] });
});

app.get("/pictures/new", requireAuth, async (c) => {
  const tags = (await listTags(c.env.TAGS)).map((t) => t.tag);
  return page(c, pictureNewHtml(tags), { title: "Uploaden" });
});

app.post("/pictures", requireAuth, async (c) => {
  const body = await c.req.parseBody({ all: true });
  const title = asString(body.title).trim();
  const description = asString(body.description);
  const visible = asString(body.visible) === "1";
  const tagIds = asStringArray(body.tag_ids).filter(isValidTag);
  const fileRaw = body.image;
  const file = Array.isArray(fileRaw) ? fileRaw[0] : fileRaw;
  const tags = (await listTags(c.env.TAGS)).map((t) => t.tag);
  const errors: string[] = [];

  if (!title) {
    errors.push("Titel moet opgegeven zijn");
  }
  if (!(file instanceof File) || file.size === 0) {
    errors.push("Afbeelding moet opgegeven zijn");
  } else {
    const imgErr = validateImage(file.type, file.size);
    if (imgErr) {
      errors.push(imgErr);
    }
  }

  if (errors.length > 0) {
    return page(
      c,
      pictureNewHtml(tags, {
        title,
        description,
        visible,
        tagIds,
        errors,
      }),
      { title: "Uploaden" },
    );
  }

  const image = file as File;
  const id = await nextPictureId(c.env.PICTURES);
  const r2Key = r2KeyFor(id);
  await c.env.IMAGES.put(r2Key, await image.arrayBuffer(), {
    httpMetadata: { contentType: image.type },
  });
  const picture: Picture = {
    id,
    title,
    description,
    visible,
    tags: tagIds,
    r2Key,
    contentType: image.type,
    createdAt: new Date().toISOString(),
  };
  await putPicture(c.env.PICTURES, picture);
  await syncPictureTags(c.env.TAGS, id, tagIds, []);
  await purgePublic(c, pictureCacheTags(id, tagIds));
  setFlash(c, { notice: "Afbeelding geüpload" });
  return c.redirect(`/pictures/${id}`);
});

app.get("/pictures/:id/edit", requireAuth, async (c) => {
  const id = c.req.param("id") ?? "";
  const picture = await getPicture(c.env.PICTURES, id);
  if (!picture) {
    return c.html(layout(notFoundHtml(), { isLoggedIn: true }), 404);
  }
  const tags = (await listTags(c.env.TAGS)).map((t) => t.tag);
  return page(c, pictureEditHtml(picture, tags), { title: "Bewerken" });
});

app.get("/pictures/:id/preview", requireAuth, async (c) => {
  const id = c.req.param("id") ?? "";
  const picture = await getPicture(c.env.PICTURES, id);
  if (!picture) {
    return c.notFound();
  }
  const object = await c.env.IMAGES.get(picture.r2Key);
  if (!object) {
    return c.notFound();
  }
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", picture.contentType);
  headers.set("Cache-Control", PRIVATE_NO_STORE);
  lockImage(headers);
  return c.body(object.body, { headers });
});

app.get("/pictures/:id/image", async (c) => {
  const id = c.req.param("id") ?? "";
  if (!isValidPictureId(id)) {
    setPublicCache(c, ["pictures"], "notfound");
    return c.notFound();
  }
  const picture = await getPicture(c.env.PICTURES, id);
  if (!picture || !picture.visible) {
    setPublicCache(c, [`image-${id}`], "notfound");
    return c.notFound();
  }
  const object = await c.env.IMAGES.get(picture.r2Key);
  if (!object) {
    setPublicCache(c, [`image-${id}`], "notfound");
    return c.notFound();
  }
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", picture.contentType);
  headers.set("Cache-Control", IMAGE_CACHE_CONTROL);
  headers.set(
    "Cache-Tag",
    uniqueTags(["pages", "pictures", `image-${id}`, `picture-${id}`]).join(","),
  );
  lockImage(headers);
  return c.body(object.body, { headers });
});

app.get("/pictures/:id", async (c) => {
  const id = c.req.param("id") ?? "";
  if (!isValidPictureId(id)) {
    return publicPage(c, notFoundHtml(), {
      tags: ["pictures"],
      notfound: true,
    });
  }
  const picture = await getPicture(c.env.PICTURES, id);
  if (!picture || !picture.visible) {
    return publicPage(c, notFoundHtml(), {
      tags: [`picture-${id}`],
      notfound: true,
    });
  }
  return publicPage(c, pictureShowHtml(picture), {
    title: picture.title,
    tags: pictureCacheTags(picture.id, picture.tags),
  });
});

app.post("/pictures/:id", requireAuth, async (c) => {
  const id = c.req.param("id") ?? "";
  const existing = await getPicture(c.env.PICTURES, id);
  if (!existing) {
    return c.html(layout(notFoundHtml(), { isLoggedIn: true }), 404);
  }
  const body = await c.req.parseBody({ all: true });
  const title = asString(body.title).trim();
  const description = asString(body.description);
  const visible = asString(body.visible) === "1";
  const tagIds = asStringArray(body.tag_ids).filter(isValidTag);
  const allTags = (await listTags(c.env.TAGS)).map((t) => t.tag);

  if (!title) {
    return page(
      c,
      pictureEditHtml({ ...existing, title, description, visible, tags: tagIds }, allTags, [
        "Titel moet opgegeven zijn",
      ]),
      { title: "Bewerken" },
    );
  }

  const next: Picture = {
    ...existing,
    title,
    description,
    visible,
    tags: tagIds,
  };
  await putPicture(c.env.PICTURES, next);
  await syncPictureTags(c.env.TAGS, id, tagIds, existing.tags);
  await purgePublic(c, [
    ...pictureCacheTags(id, tagIds),
    ...existing.tags.map((t) => `tag-${t}`),
  ]);
  setFlash(c, { notice: "Afbeelding bijgewerkt" });
  return c.redirect(`/pictures/${id}`);
});

app.post("/pictures/:id/delete", requireAuth, async (c) => {
  const id = c.req.param("id") ?? "";
  const existing = await getPicture(c.env.PICTURES, id);
  if (!existing) {
    return c.html(layout(notFoundHtml(), { isLoggedIn: true }), 404);
  }
  await deletePicture(c.env.PICTURES, id);
  await c.env.IMAGES.delete(existing.r2Key);
  await syncPictureTags(c.env.TAGS, id, [], existing.tags);
  await purgePublic(c, pictureCacheTags(id, existing.tags));
  setFlash(c, { notice: "Afbeelding verwijderd" });
  return c.redirect("/pictures");
});

/** `/fonts/<file>.woff2` is stored as `jasmijn/<file>.woff2` in the shared font bucket. */
function jasmijnFontKey(pathname: string): string | null {
  const prefix = "/fonts/";
  if (!pathname.startsWith(prefix)) return null;
  const name = pathname.slice(prefix.length);
  if (!/^[A-Za-z0-9._~-]+\.woff2$/.test(name)) return null;
  return `jasmijn/${name}`;
}

/** Drop validators so a cached error that shares the file ETag cannot stick. */
function replaceAsset(asset: Response): Response {
  if (asset.status === 304 || asset.status === 204) {
    return new Response(null, {
      status: asset.status,
      headers: { "cache-control": "no-store" },
    });
  }
  const headers = new Headers(asset.headers);
  headers.delete("etag");
  headers.delete("last-modified");
  headers.set("cache-control", "public, max-age=3600");
  return new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
}

app.notFound(async (c) => {
  // A fresh request drops If-None-Match. Cloning the client request keeps it
  // in workerd, so a cached 500 revalidates with 304 and is served forever.
  // Scanner paths are not fetched: that subrequest is a high-risk Workers Issue.
  const assetUrl = new URL(c.req.url);
  assetUrl.search = "";
  assetUrl.hash = "";
  if (
    (c.req.method === "GET" || c.req.method === "HEAD") &&
    isStaticAssetPath(assetUrl.pathname)
  ) {
    const font = jasmijnFontKey(assetUrl.pathname);
    if (font) {
      const object = await c.env.FONTS.get(font);
      if (!object) {
        return c.html(layout(notFoundHtml()), 404);
      }
      const headers = new Headers();
      headers.set("content-type", "font/woff2");
      headers.set("cache-control", "public, max-age=86400");
      if (typeof object.size === "number") {
        headers.set("content-length", String(object.size));
      }
      return new Response(c.req.method === "HEAD" ? null : object.body, {
        status: 200,
        headers,
      });
    }
    const asset = await c.env.ASSETS.fetch(
      new Request(assetUrl.toString(), {
        method: c.req.method === "HEAD" ? "HEAD" : "GET",
      }),
    );
    if (asset.status !== 404) {
      return replaceAsset(asset);
    }
  }
  return c.html(layout(notFoundHtml()), 404);
});

app.onError(async (err, c) => {
  if (err instanceof HTTPException) {
    const res = err.getResponse();
    const headers = new Headers(res.headers);
    headers.set("cache-control", "no-store");
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  c.header("Cache-Control", "no-store");
  return c.html(layout("<h1>500 SERVER ERROR</h1>"), 500);
});

export { app };

type SiteBinding = {
  fetch(request: Request): Promise<Response>;
};

function siteEntrypoint(ctx: ExecutionContext): SiteBinding | null {
  const site = (ctx.exports as { Site?: SiteBinding } | undefined)?.Site;
  if (!site || typeof site.fetch !== "function") {
    return null;
  }
  return site;
}

/** Cached HTML and images. The public gateway calls this after the host check. */
export class Site extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    return app.fetch(request, this.env, this.ctx);
  }
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    // Cache is disabled on this entrypoint. The www redirect has to run on
    // every request; a hit would skip it and could replay a 301 onto the apex.
    const redirect = redirectWwwToApex(new URL(request.url));
    if (redirect) {
      return redirect;
    }
    const site = siteEntrypoint(ctx);
    if (site) {
      return site.fetch(request);
    }
    return app.fetch(request, env, ctx);
  },
};
