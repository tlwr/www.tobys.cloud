import { button, flash, pwaHead, PWA_VIEWPORT, siteHeader, stylesheetLink } from "@tobys/ui";
import { isPublicPostUrl } from "./documents";
import type { SearchHit } from "./turbopuffer";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hitHtml(hit: SearchHit): string {
  const title = escapeHtml(hit.title);
  const excerpt = hit.excerpt ? `<p>${escapeHtml(hit.excerpt)}</p>` : "";
  if (!isPublicPostUrl(hit.url)) {
    return `<li>${title}${excerpt}</li>`;
  }
  return `<li><a href="${escapeHtml(hit.url)}">${title}</a>${excerpt}</li>`;
}

export function page(options: {
  query: string;
  hits: SearchHit[] | null;
  error: string | null;
}): string {
  const query = escapeHtml(options.query);
  let results = "";
  if (options.error) {
    results = flash("error", escapeHtml(options.error));
  } else if (options.hits && options.query) {
    results =
      options.hits.length === 0
        ? "<p>No documents matched.</p>"
        : `<h2>Results</h2><ul>${options.hits.map(hitHtml).join("")}</ul>`;
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="${PWA_VIEWPORT}">
    ${pwaHead({ shortTitle: "search", themeLight: "#f2f0ec", themeDark: "#111111" })}
    ${stylesheetLink()}
    <title>search</title>
  </head>
  <body>
    <main class="container">
      ${siteHeader("search")}
      <p>Public posts on <a href="https://www.toby.codes/posts">www.toby.codes</a>.</p>
      <form method="get" action="/">
        <p>
          <label for="q">Query</label>
          <input class="field" id="q" name="q" type="search" value="${query}" maxlength="200" autofocus>
        </p>
        <p>${button("search", { primary: true, type: "submit" })}</p>
      </form>
      ${results}
    </main>
  </body>
</html>`;
}
