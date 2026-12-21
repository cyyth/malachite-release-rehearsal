// A write that fails half way, as on a full disk (malachite#531, #533, #534): the file is as it was, a note isn't
// sealed, no cut or temporary file stays, the refusal says why in plain words, and the picture editor stays open with
// the edit. The browser tests need the build (dist/) and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";
import { png } from "./png.ts";

/** Every write to a file whose path has `name` puts half of it down and fails, as the system does; returns what puts
 *  the disk back. */
function fullDisk(name: string) {
  const real = fs.writeFileSync,
    open = fs.openSync,
    opened = new Map<number, string>(); // a new file is written through its descriptor
  fs.openSync = ((file: string, ...rest: [fs.OpenMode, fs.Mode?]) => {
    const fd = open(file, ...rest);
    opened.set(fd, String(file));
    return fd;
  }) as typeof fs.openSync;
  fs.writeFileSync = ((file: fs.PathOrFileDescriptor, data: string, o?: fs.WriteFileOptions) => {
    if (!String(typeof file === "number" ? opened.get(file) : file).includes(name)) return real(file, data, o);
    real(file, data.slice(0, data.length / 2), o);
    throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
  }) as typeof fs.writeFileSync;
  return () => {
    fs.writeFileSync = real;
    fs.openSync = open;
  };
}

/** Every upload's temporary file takes a few bytes and fails; returns what puts the disk back. */
function noRoomForUploads() {
  const real = fs.createWriteStream;
  fs.createWriteStream = ((file: string, o?: object) =>
    String(file).endsWith(".upload.tmp")
      ? new Writable({
          write(_chunk, _encoding, done) {
            fs.writeFileSync(file, "half");
            done(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
          },
        })
      : real(file, o)) as typeof fs.createWriteStream;
  return () => {
    fs.createWriteStream = real;
  };
}

test("an upload over a file that fails leaves the file, at the write and at the last rename", async () => {
  const tmp = tempDir("mlc-full-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_fullup", name: "Full hub" });
  fs.writeFileSync(path.join(hub, "rig.png"), "the old picture");
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  const rename = fs.renameSync;
  try {
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const upload = async (replace: boolean) => {
      const r = await fetch(`${base}/api/upload?path=rig.png${replace ? "&replace=1" : ""}`, {
        method: "POST",
        headers: { origin: base },
        body: "n".repeat(1 << 20),
      });
      return { ok: r.ok, ...((await r.json()) as { error?: string }) };
    };
    const left = (what: string, r: { ok: boolean; error?: string }) => {
      assert.equal(r.ok, false, what);
      assert.equal(r.error, "there is no space left on the disk", what);
      assert.deepEqual(
        fs.readdirSync(hub).filter((f) => f !== ".paperboat" && !f.startsWith(".git")),
        ["rig.png"],
        what,
      );
      assert.equal(fs.readFileSync(path.join(hub, "rig.png"), "utf8"), "the old picture", what);
    };
    const room = noRoomForUploads();
    try {
      left("replacing", await upload(true));
      left("a second file of that name (a drop, a paste)", await upload(false));
    } finally {
      room();
    }
    fs.renameSync = ((from: string, to: string) => {
      if (String(from).endsWith(".upload.tmp"))
        throw Object.assign(new Error("ENOSPC: no space left on device, rename"), { code: "ENOSPC" });
      return rename(from, to);
    }) as typeof fs.renameSync;
    left("the last rename", await upload(true));
    fs.renameSync = rename;
    assert.ok((await upload(true)).ok);
    assert.equal(fs.statSync(path.join(hub, "rig.png")).size, 1 << 20);
  } finally {
    fs.renameSync = rename;
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the picture editor, saving on a full disk: it stays open with the edit, and says why", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("mlc-full-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_fullpic", name: "Pictures" }),
    file = path.join(hub, "rig.png"),
    picture = png(600, 400, [204, 51, 51]);
  fs.writeFileSync(file, picture);
  fs.writeFileSync(path.join(hub, "pictures.md"), "# Pictures\n\n![[rig.png|The rig]]\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  let room = () => {};
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
    await page.goto(`${url}?open=pictures.md&mode=blocks`);
    const figure = page.locator(".pm-doc figure.media").first();
    await figure.hover();
    await figure.getByRole("button", { name: "Edit (crop, rotate)" }).click();
    const editor = page.locator(".pb-imgedit");
    await editor.waitFor({ timeout: 15_000 });
    await page.locator(".shot-image svg image").first().waitFor({ state: "attached" });
    await page
      .getByRole("button", { name: /^Rotate/ })
      .first()
      .click();
    room = noRoomForUploads();
    await page.keyboard.press("Control+s");
    await page.locator(".toast", { hasText: "no space left" }).waitFor();
    await page.waitForTimeout(1200);
    assert.ok(await editor.isVisible(), "the editor stays");
    assert.ok(fs.readFileSync(file).equals(picture), "the original stays in place");
    // with room again, the same edit saves
    room();
    await page.keyboard.press("Control+s");
    await editor.waitFor({ state: "detached", timeout: 15_000 });
    assert.ok(!fs.readFileSync(file).equals(picture));
  } finally {
    room();
    await close();
  }
});

test("a full disk: Seal, a save and a new file leave what was there, and say why", async () => {
  const tmp = tempDir("mlc-full-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_full", name: "Full hub" }),
    note = `---\nid: n_1\nstatus: open\n---\n# Long\n\n${"A line that must not be lost.\n".repeat(150)}`;
  fs.writeFileSync(path.join(hub, "long.md"), note);
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  try {
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const send = async (method: string, url: string, body: object) => {
      const r = await fetch(`${base}${url}`, {
        method,
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify(body),
      });
      return { ok: r.ok, ...((await r.json()) as { error?: string; path?: string }) };
    };
    const files = () => fs.readdirSync(hub).filter((f) => f !== ".paperboat" && !f.startsWith(".git"));
    const whole = (what: string, r: { ok: boolean; error?: string }) => {
      assert.equal(r.ok, false, what);
      assert.match(String(r.error), /^[\w-]+\.md couldn't be saved: the disk is full$/, what);
      assert.equal(fs.readFileSync(path.join(hub, "long.md"), "utf8"), note, what);
      assert.deepEqual(files(), ["long.md"], what);
    };
    for (const [what, name, method, url, body] of [
      ["Seal", "long.md", "POST", "/api/seal", { path: "long.md" }],
      ["a save", "long.md", "PUT", "/api/note?path=long.md", { text: "# Other\n" }],
      ["a new note", "fresh", "POST", "/api/note", { dir: "", title: "Fresh" }],
      ["a new file", "linked", "POST", "/api/create", { path: "linked.md" }],
    ] as const) {
      const room = fullDisk(name);
      try {
        whole(what, await send(method, url, body));
      } finally {
        room();
      }
    }
    // with room again, Seal seals the whole note
    assert.ok((await send("POST", "/api/seal", { path: "long.md" })).ok);
    // a move to the trash that fails: the trash's own words, which say which file, and the file stays
    const room = fullDisk("trashed.json");
    try {
      const r = await send("POST", "/api/trash", { path: "long.md" });
      assert.equal(r.error, "long.md couldn't go to the trash: the disk is full");
      assert.deepEqual(files(), ["long.md"]);
    } finally {
      room();
    }
    const sealed = fs.readFileSync(path.join(hub, "long.md"), "utf8");
    assert.match(sealed, /^status: sealed$/m);
    assert.ok(sealed.endsWith(note.slice(note.indexOf("# Long"))));
  } finally {
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("restoring a version on a full disk: each file stays as it was, and the reason is in plain words", async () => {
  const tmp = tempDir("mlc-full-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_fullold", name: "Old versions" }),
    at = (rel: string) => path.join(hub, rel),
    read = (rel: string) => fs.readFileSync(at(rel)),
    old = png(8, 8, [204, 51, 51]),
    newer = png(9, 9, [51, 51, 204]);
  fs.mkdirSync(at("data"));
  fs.writeFileSync(at("a.md"), "# One\n\nthe first words\n");
  fs.writeFileSync(at("data/rig.png"), old);
  fs.writeFileSync(at("data/run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  try {
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = async (url: string, body: object) => {
      const r = await fetch(`${base}${url}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify(body),
      });
      return { ok: r.ok, ...((await r.json()) as { error?: string; id?: string }) };
    };
    fs.appendFileSync(at("a.md"), "and more\n"); // something to make a version of
    const { id } = await post("/api/versions/checkpoint", {});
    assert.ok(id);
    fs.writeFileSync(at("a.md"), "# Two\n");
    fs.writeFileSync(at("data/rig.png"), newer);
    fs.rmSync(at("data/run.sh"));
    fs.writeFileSync(at("since.md"), "added since\n");
    const now = () => [
      String(read("a.md")),
      read("data/rig.png").equals(newer),
      fs.readdirSync(at("data")).sort(),
      fs.readdirSync(hub).filter((f) => f.endsWith(".tmp")),
    ];
    const before = now();
    for (const [name, rel] of [
      ["a.md", "a.md"],
      ["rig.png", "data"],
      ["a.md", ""], // the whole hub
    ]) {
      const room = fullDisk(name);
      try {
        const r = await post("/api/versions/restore", { id, path: rel });
        assert.equal(r.error, `${name} couldn't be saved: the disk is full`, rel);
        assert.deepEqual(now(), before, rel);
      } finally {
        room();
      }
    }
    assert.ok((await post("/api/versions/restore", { id, path: "" })).ok);
    assert.equal(String(read("a.md")), "# One\n\nthe first words\nand more\n");
    assert.ok(read("data/rig.png").equals(old), "a picture, byte for byte");
    assert.equal(String(read("data/run.sh")), "#!/bin/sh\n", "a file that wasn't there any more");
    if (process.platform !== "win32") assert.ok(fs.statSync(at("data/run.sh")).mode & 0o100, "still runnable");
    assert.equal(String(read("since.md")), "added since\n", "one added since stays");
    // the disk fills after the first file: that one is the version's, and the message says it stopped part way
    fs.writeFileSync(at("a.md"), "# Four\n");
    fs.writeFileSync(at("data/rig.png"), newer);
    const half = fullDisk("rig.png");
    try {
      const r = await post("/api/versions/restore", { id, path: "" });
      assert.equal(r.id, "malachite.msg.restore-stopped");
      assert.match(String(r.error), /^Restore stopped part way: .*the disk is full.*Some files are the version's now/);
      assert.equal(String(read("a.md")), "# One\n\nthe first words\nand more\n");
      assert.ok(read("data/rig.png").equals(newer));
    } finally {
      half();
    }
    const gone = await post("/api/versions/restore", { id, path: "since.md" });
    assert.equal(gone.error, "since.md is not in that version");
    // the version before the restore can't be made: said without the Git command, and nothing changes
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const objects = path.join(tmp, "home", "hubs", "h_fullold", "git", "objects");
    const dirs = [objects, ...fs.readdirSync(objects).map((d) => path.join(objects, d))];
    fs.writeFileSync(at("a.md"), "# Three\n");
    for (const d of dirs) fs.chmodSync(d, 0o555);
    try {
      const r = await post("/api/versions/restore", { id, path: "a.md" });
      assert.match(String(r.error), /^no permission for that/);
      assert.equal(String(read("a.md")), "# Three\n");
    } finally {
      for (const d of dirs) fs.chmodSync(d, 0o755);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a screenshot saved over one of the same name on a full disk: the old pictures stay", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("mlc-full-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_fullshot", name: "Shots" }),
    shots = path.join(hub, "screenshots");
  fs.mkdirSync(shots);
  const names = ["taken-dark.webp", "taken-light.webp", "taken.scene.toml"];
  for (const n of names) fs.writeFileSync(path.join(shots, n), "the old one");
  fs.writeFileSync(path.join(hub, "index.md"), "# Home\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  let room = () => {};
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    // the browser's screen capture, as a canvas: no prompt, and no tab to be checked
    await page.addInitScript(() => {
      (window as unknown as { paperboatShell: object }).paperboatShell = {};
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = document.createElement("canvas");
        c.width = innerWidth;
        c.height = innerHeight;
        const g = c.getContext("2d") as CanvasRenderingContext2D;
        setInterval(() => {
          g.fillStyle = "#888";
          g.fillRect(0, 0, c.width, c.height);
        }, 30);
        return c.captureStream(30);
      };
    });
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^index/ })
      .first()
      .click();
    await page.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Screenshot and annotate/ }).click();
    await page.getByRole("button", { name: /^Capture/ }).click();
    await page.getByRole("button", { name: /^Save…/ }).click({ timeout: 30_000 });
    const save = page.getByRole("dialog", { name: "Save into the open folder" });
    await save.getByRole("textbox").fill("taken");
    await save.getByRole("button", { name: /^Save/ }).click();
    room = noRoomForUploads();
    await page
      .getByRole("dialog", { name: /Replace/ })
      .getByRole("button", { name: /^Replace/ })
      .click();
    await page.getByText("there is no space left on the disk").first().waitFor();
    assert.deepEqual(fs.readdirSync(shots).sort(), names);
    for (const n of names) assert.equal(fs.readFileSync(path.join(shots, n), "utf8"), "the old one", n);
  } finally {
    room();
    await close();
  }
});
