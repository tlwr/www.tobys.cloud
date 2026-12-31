/** Shared class names for https://assets.tobys.cloud/v1/toby.css */
export const STYLESHEET = "https://assets.tobys.cloud/v1/toby.css";

export const cls = {
  header: "site-header",
  nav: "nav",
  button: "btn",
  buttonPrimary: "btn btn-primary",
  flashOk: "flash flash-ok",
  flashError: "flash flash-error",
  flashLegend: "flash-legend",
  field: "field",
  table: "data",
  region: "region",
  viewport: "viewport",
  title: "title",
  shiftLeft: "shift shift-left",
  shiftRight: "shift shift-right",
} as const;

export function stylesheetLink(): string {
  return `<link rel="stylesheet" href="${STYLESHEET}">`;
}

export const PWA_VIEWPORT =
  "width=device-width, initial-scale=1, viewport-fit=cover";

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

/** Head tags for Add to Home Screen. Pair with viewport-fit=cover. */
export function pwaHead(opts: {
  shortTitle: string;
  themeLight: string;
  themeDark: string;
}): string {
  const title = escapeAttr(opts.shortTitle);
  return `<meta name="theme-color" content="${escapeAttr(opts.themeLight)}" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="${escapeAttr(opts.themeDark)}" media="(prefers-color-scheme: dark)">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${title}">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">`;
}

export type PwaAsset = {
  type: string;
  encoding: "utf8" | "base64";
  body: string;
};

export function servePwaAsset(
  pathname: string,
  method: string,
  assets: Record<string, PwaAsset>,
): Response | null {
  if (method !== "GET" && method !== "HEAD") {
    return null;
  }
  const asset = assets[pathname];
  if (!asset) {
    return null;
  }
  const headers = {
    "content-type": asset.type,
    "cache-control": "public, max-age=86400",
    "x-content-type-options": "nosniff",
  };
  if (method === "HEAD") {
    return new Response(null, { headers });
  }
  if (asset.encoding === "utf8") {
    return new Response(asset.body, { headers });
  }
  const binary = atob(asset.body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Response(bytes, { headers });
}

/** messageHtml is inserted as HTML. Escape text first. */
export function flash(kind: "ok" | "error", messageHtml: string): string {
  const ok = kind === "ok";
  return `<div class="${ok ? cls.flashOk : cls.flashError}" role="${ok ? "status" : "alert"}"><span class="${cls.flashLegend}">${ok ? "OK" : "ERROR"}</span>${messageHtml}</div>`;
}

export function siteHeader(titleHtml: string, navHtml = ""): string {
  return `<header class="${cls.header}"><h1 class="${cls.title}">${titleHtml}</h1>${navHtml}</header>`;
}

export function nav(itemsHtml: string): string {
  return `<nav class="${cls.nav}">${itemsHtml}</nav>`;
}

export function button(
  labelHtml: string,
  opts: { primary?: boolean; type?: string } = {},
): string {
  const type = opts.type ?? "button";
  const klass = opts.primary ? cls.buttonPrimary : cls.button;
  return `<button class="${klass}" type="${type}">${labelHtml}</button>`;
}

export function field(opts: {
  id: string;
  name: string;
  label: string;
  type?: string;
  value?: string;
}): string {
  const type = opts.type ?? "text";
  const value = opts.value ? ` value="${opts.value}"` : "";
  return `<label for="${opts.id}">${opts.label}</label><input class="${cls.field}" id="${opts.id}" name="${opts.name}" type="${type}"${value}>`;
}

export function table(head: string[], rows: string[][]): string {
  const th = head.map((cell) => `<th>${cell}</th>`).join("");
  const body = rows
    .map(
      (row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`,
    )
    .join("");
  return `<table class="${cls.table}"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

export function region(innerHtml: string): string {
  return `<div class="${cls.region}">${innerHtml}</div>`;
}

export function viewport(innerHtml: string): string {
  return `<div class="${cls.viewport}">${innerHtml}</div>`;
}
