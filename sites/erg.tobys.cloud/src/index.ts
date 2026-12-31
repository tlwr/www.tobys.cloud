import { handleMcp, protectedResourceMetadata, type Env } from "./mcp";
import { servePwaAsset } from "./pwa";

const HOME = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#f2f0ec" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#111111" media="(prefers-color-scheme: dark)">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="erg">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="https://assets.tobys.cloud/v1/toby.css">
  <title>erg.tobys.cloud</title>
</head>
<body>
  <main class="container">
    <h1>Concept2 logbook</h1>
    <p>Read-only MCP for one logbook. Connect an assistant to <code>https://erg.tobys.cloud/mcp</code>. Sign-in is auth.tobys.cloud, and the account needs the erg:read permission.</p>
  </main>
</body>
</html>`;

function metadata(): Response {
  return Response.json(protectedResourceMetadata(), {
    headers: { "cache-control": "public, max-age=3600" },
  });
}

export default {
  async fetch(request: Request, env: Env = {}): Promise<Response> {
    const url = new URL(request.url);
    const pwa = servePwaAsset(url.pathname, request.method);
    if (pwa) {
      return pwa;
    }
    if (
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      if (request.method !== "GET") {
        return new Response("Method not allowed", { status: 405 });
      }
      return metadata();
    }
    if (url.pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405 });
      }
      return handleMcp(request, env);
    }
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(HOME, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  },
};
