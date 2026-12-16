// The page others on the network get until they are signed in to a shared hub (share.ts): one card with the developer code
// and a name. No script, and nothing is fetched for it: its mark and fonts are in the page itself, so no other address
// has to answer without a session. Nothing of the hub is on it, not even its name.
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

export const SIGN_IN = "/share/sign-in";
const DIST = path.join(import.meta.dirname, "..", "dist");

/** A file of the app's page as a data: URL, "" when it isn't there (no build). */
function inline(dir: string, name: RegExp, type: string): string {
  try {
    const f = fs.readdirSync(path.join(DIST, dir)).find((x) => name.test(x));
    return f ? `data:${type};base64,${fs.readFileSync(path.join(DIST, dir, f)).toString("base64")}` : "";
  } catch {
    return "";
  }
}
const face = (family: string, weight: string, name: RegExp) => {
  const url = inline("fonts", name, "font/woff2");
  return url ? `@font-face{font-family:"${family}";font-weight:${weight};src:url(${url}) format("woff2")}` : "";
};

// the kit's colours as Malachite has them, light and dark by the browser's own
let style = "";
const styles = () =>
  (style ||= `${face("Schibsted Grotesk", "400 900", /^schibsted-grotesk-\w+\.woff2$/)}${face("IBM Plex Mono", "500", /^ibm-plex-mono-500-\w+\.woff2$/)}
:root{color-scheme:light dark;--ground:#dcdcd8;--panel:#eaeae6;--raised:#f2f2ef;--well:#dcdcd7;--shade:rgb(0 0 0/.08);--text:#161616;--muted:#4f4f4a;--line:#cfcfca;--accent:#417565;--accent-text:#396759;--danger:#d92d20;--danger-text:#b42318}
@media (prefers-color-scheme:dark){:root{--ground:#111;--panel:#1a1a1a;--raised:#222;--well:#111;--shade:rgb(0 0 0/.5);--text:#e3e3de;--muted:#bdbdb8;--line:#2e2e2e;--accent:#99d0ba;--accent-text:#99d0ba;--danger:#ff5c4d;--danger-text:#ff5c4d}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--ground);color:var(--text);font:14px/1.5 "Schibsted Grotesk",system-ui,sans-serif}
main{width:100%;max-width:360px;padding:28px 28px 24px;border:1px solid var(--line);border-radius:18px;background:var(--panel)}
main,form{display:grid;gap:16px}
header{display:flex;align-items:center;gap:10px}header img{width:28px;height:28px}
h1{margin:0;font-size:22px;font-weight:600;line-height:1.2}p{margin:0;color:var(--muted);font-size:13px}
.field{display:grid;gap:6px}label{font-weight:500;font-size:13px}
input{width:100%;height:38px;padding:0 12px;border:0;border-radius:10px;background:var(--well);box-shadow:inset 0 1px 2px var(--shade);color:inherit;font:inherit}
#code{font:500 15px "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.02em}
input[aria-invalid]{outline:1.5px solid var(--danger)}.err{color:var(--danger-text)}
button,.go{display:grid;place-items:center;width:100%;height:38px;border-radius:10px;font:inherit;font-weight:600;cursor:pointer;background:color-mix(in srgb,var(--accent) 18%,var(--raised));border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);color:var(--accent-text);text-decoration:none}
:focus-visible{outline:2px solid var(--text);outline-offset:2px}`);

/** Text as HTML shows it, in an attribute too. */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A page of the one card, `body` its HTML. */
function card(res: http.ServerResponse, status: number, body: string, headers: http.OutgoingHttpHeaders = {}) {
  const mark = inline("marks/malachite", /^rest\.webp$/, "image/webp");
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  });
  res.end(
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Malachite</title><style>${styles()}</style></head><body><main><header>${mark && `<img src="${mark}" alt="">`}<h1>Malachite</h1></header>${body}</main></body></html>\n`,
  );
}

/** What was wrong with a try: said under its field. `wait`: the seconds until the next one is looked at. `name`: what
 *  they typed there, so they needn't again; the code is never said back. */
export type Wrong = { status: number; code?: string; noName?: string; name?: string; wait?: number };

export function signInPage(res: http.ServerResponse, w: Wrong = { status: 401 }) {
  const err = (id: string, why?: string) => (why ? `<p class="err" id="${id}" role="alert">${why}</p>` : "");
  const bad = (id: string, why?: string) => (why ? ` aria-invalid="true" aria-describedby="${id}"` : "");
  card(
    res,
    w.status,
    `<p>A shared hub. The code is in the terminal where Malachite was started.</p>
<form method="post" action="${SIGN_IN}">
<div class="field"><label for="code">Code</label><input id="code" name="code" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required${w.noName ? "" : " autofocus"}${bad("code-why", w.code)}>${err("code-why", w.code)}</div>
<div class="field"><label for="name">Your name</label><input id="name" name="name" type="text" autocomplete="name" maxlength="60" required value="${esc(w.name ?? "")}"${w.noName ? " autofocus" : ""}${bad("name-why", w.noName)}>${err("name-why", w.noName)}</div>
<button>Open the hub</button></form>
<p>The connection isn't encrypted. Use it on a network you trust.</p>`,
    w.wait ? { "retry-after": String(w.wait) } : {},
  );
}

/** The hub isn't open on its computer now. */
export const closedPage = (res: http.ServerResponse) =>
  card(
    res,
    503,
    `<p>The hub isn't open on the computer that shares it. Ask for it to be opened there.</p><a class="go" href="/">Try again</a>`,
  );
