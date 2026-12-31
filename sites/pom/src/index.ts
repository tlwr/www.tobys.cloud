import { pwaHead, PWA_VIEWPORT, servePwaAsset, stylesheetLink } from "@tobys/ui";
import { PWA_ASSETS } from "./pwa-assets";

const baseTemplate = [
  `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="${PWA_VIEWPORT}">
    ${pwaHead({ shortTitle: "pom", themeLight: "#f2f0ec", themeDark: "#111111" })}
    ${stylesheetLink()}
    <title>pom.tobys.cloud</title>
  </head>

  <body>
    <div class="container">
      <header>
        <h1>🍅 pom</h1>
      </header>
    </div>

    <main class="container">
`,
  `
    </main>
`,
  `
  </body>
</html>`,
] as const;

function render(body: string): string {
  return baseTemplate[0] + body + baseTemplate[1] + baseTemplate[2];
}

/** Notify once, from /done. The countdown page sets the flag before redirecting. */
function doneScript(): string {
  return `
            <script>
            if (sessionStorage.getItem("pom-notified") === "1") {
              sessionStorage.removeItem("pom-notified");
            } else if (typeof Notification !== "undefined" && Notification.permission === "granted") {
              new Notification("🍅 pom", { body: "done" });
            } else if (typeof Notification !== "undefined" && Notification.permission !== "denied") {
              Notification.requestPermission().then((permission) => {
                if (permission === "granted") new Notification("🍅 pom", { body: "done" });
              });
            }
            </script>`;
}

/**
 * One timeout, scheduled from the page load rather than from another timer.
 * A chained interval is clamped in a background tab, so the notification
 * never runs. The clock interval is cleared when the tab is hidden.
 */
function countdownScript(end: number): string {
  return `
            <script>
            (() => {
              const end = ${end};
              const minsElem = document.querySelector("#mins");
              const secsElem = document.querySelector("#secs");
              let notified = false;

              const renderClock = () => {
                const delta = Math.max(0, end - Date.now());
                const total = Math.ceil(delta / 1000);
                minsElem.textContent = String(Math.floor(total / 60));
                secsElem.textContent = String(total % 60);
                return delta;
              };

              const finish = () => {
                if (notified) return;
                notified = true;
                try {
                  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                    new Notification("🍅 pom", { body: "done" });
                    sessionStorage.setItem("pom-notified", "1");
                  }
                } catch (e) {}
                location.replace("/done");
              };

              if (typeof Notification !== "undefined" && Notification.permission === "default") {
                Notification.requestPermission();
              }

              const remaining = end - Date.now();
              if (remaining <= 0) finish();
              else setTimeout(finish, remaining);

              let clock = 0;
              const startClock = () => {
                if (clock) return;
                const tick = () => {
                  if (renderClock() <= 0) finish();
                };
                tick();
                clock = setInterval(tick, 1000);
              };
              const stopClock = () => {
                clearInterval(clock);
                clock = 0;
              };
              document.addEventListener("visibilitychange", () => {
                if (document.hidden) stopClock();
                else startClock();
              });
              if (document.hidden) renderClock();
              else startClock();
            })();
            </script>`;
}

function plain(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function isForm(request: Request): boolean {
  const type = request.headers.get("content-type") ?? "";
  return (
    type.startsWith("application/x-www-form-urlencoded") ||
    type.startsWith("multipart/form-data")
  );
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const pwa = servePwaAsset(pathname, request.method, PWA_ASSETS);
    if (pwa) {
      return pwa;
    }

    if (request.method === "POST") {
      if (pathname !== "/") return plain(404, "Not found");
      if (!isForm(request)) return plain(415, "Unsupported media type");

      const form = await request.formData();
      let minutes = parseInt(String(form.get("minutes") ?? "25"), 10);
      if (Number.isNaN(minutes)) {
        minutes = 25;
      }

      const finished = new Date(Date.now() + 1000 * 60 * minutes);
      return Response.redirect(`https://${url.host}/${finished.getTime()}`, 302);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return plain(404, "Not found");
    }

    let body: string;

    if (pathname === "/done") {
      body = `
            <p>done</p>
            ${doneScript()}
            <form action="/">
                <p><button class="btn" type="submit">reset</button></p>
            </form>
            `;
    } else if (/^\/\d+$/.test(pathname)) {
      const end = parseInt(pathname.replace("/", ""), 10);
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));

      body = `
            <meta http-equiv="refresh" content="${seconds};url=/done">
            <p><span id="mins"></span>m <span id="secs"></span>s</p>
            ${countdownScript(end)}
            <form action="/">
                <p><button class="btn" type="submit">reset</button></p>
            </form>
            `;
    } else if (pathname === "/") {
      body = `
            <form id="pom" method="POST" action="/">
                <p>
                  <label for="minutes">Time (minutes)</label>
                  <input class="field" id="minutes" name="minutes" type="number" value="25" min="5" max="60" step="5">
                </p>
                <p><button class="btn" id="start" type="submit">start</button></p>
            </form>
            <script>
            (() => {
              const form = document.querySelector("#pom");
              if (!form || typeof Notification === "undefined") return;
              form.addEventListener("submit", (event) => {
                if (Notification.permission !== "default") return;
                event.preventDefault();
                Notification.requestPermission().finally(() => form.submit());
              });
            })();
            </script>
            `;
    } else {
      return plain(404, "Not found");
    }

    return new Response(render(body), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  },
};
