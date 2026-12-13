// A hub's folder icons (paperboat-ui#358): .malachite/icons.toml, set by POST /api/icon, drawn from GET /api/tree; a
// folder's icon follows a move, stays while the folder is in the trash and goes when the trash is emptied.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { iconsFile, isEmoji, parseIcons, iconsText } from "../server/folderIcons.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import type { Entry } from "../shared/types.ts";

test("isEmoji: an emoji, a flag, a keycap or a joined one; never words or a path", () => {
  for (const e of ["📚", "🧪", "🇫🇷", "1️⃣", "👩‍🔬", "❤️"]) assert.ok(isEmoji(e), e);
  for (const e of ["", "a", "12", "📚 books", "../x", "#", 3, null]) assert.ok(!isEmoji(e), String(e));
});

test("icons.toml: a line a folder, by path; what isn't one is passed over", () => {
  const icons = { "Lab/Runs": "🧪", Literature: "📚", 'odd "name"': "⭐" };
  assert.deepEqual(parseIcons(iconsText(icons)), icons);
  assert.deepEqual(parseIcons('Literature = "📚"\nx = "words"\n[table]\n"a" = 3\n'), { Literature: "📚" });
});

test("POST /api/icon sets and resets a folder's icon; it follows a move and goes once deleted for good", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-icons-")));
  fs.mkdirSync(path.join(dir, "Lab", "Runs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Lab", "Runs", "a.md"), "# A\n");
  fs.writeFileSync(path.join(dir, "b.md"), "# B\n");
  new Hub(dir);
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const call = (p: string, body: object) =>
    fetch(`${base}${p}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  const icons = async () => {
    const out: Record<string, string> = {};
    const walk = (es: Entry[]) => {
      for (const e of es) {
        if (e.icon) out[e.path] = e.icon;
        if (e.children) walk(e.children);
      }
    };
    walk(await fetch(`${base}/api/tree`).then((r) => r.json()));
    return out;
  };
  try {
    assert.equal((await call("/api/icon", { path: "Lab", icon: "🧪" })).status, 200);
    assert.equal((await call("/api/icon", { path: "Lab/Runs", icon: "📈" })).status, 200);
    assert.deepEqual(await icons(), { Lab: "🧪", "Lab/Runs": "📈" });
    assert.match(fs.readFileSync(iconsFile(dir), "utf8"), /^"Lab" = "🧪"$/m);
    // not an emoji, not a folder, the hub's own: refused, nothing written
    assert.equal((await call("/api/icon", { path: "Lab", icon: "words" })).status, 400);
    assert.equal((await call("/api/icon", { path: "b.md", icon: "📚" })).status, 404);
    assert.equal((await call("/api/icon", { path: ".malachite", icon: "📚" })).status, 403);
    // a move: the folder's icon and those under it follow
    assert.equal((await call("/api/move", { from: "Lab", to: "Bench" })).status, 200);
    assert.deepEqual(await icons(), { Bench: "🧪", "Bench/Runs": "📈" });
    // Reset icon
    await call("/api/icon", { path: "Bench", icon: null });
    assert.deepEqual(await icons(), { "Bench/Runs": "📈" });
    // in the trash: kept (Undo and Restore bring it back); the trash emptied: gone, and the file with it
    assert.equal((await call("/api/trash", { path: "Bench" })).status, 200);
    await call("/api/trash/empty", {});
    assert.ok(!fs.existsSync(iconsFile(dir)));
  } finally {
    server.close();
  }
});
