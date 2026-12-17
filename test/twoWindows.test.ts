// One note typed in from two places at once (malachite#523): two windows, two tabs, two servers on one hub, a slow
// server, another program. A save names the text it was made on; one made on a text the file no longer holds is
// refused, merged in the note's lines, and saved again. The same lines changed on both sides: the window asks.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { CTRL, END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";
import { fullGit } from "./standIn.ts";

const NOTE = "# Shared\n\nalpha line\n\nmiddle line\n\nbeta line\n";
const MOD = CTRL === "⌘" ? "Meta" : "Control";

async function setup() {
  const tmp = tempDir("mlc-two-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_two", name: "two" });
  const file = path.join(hub, "a.md");
  fs.writeFileSync(file, NOTE);
  const app = await startApp(hub, { tmp });
  const errors: string[] = [];
  /** A window (its own context) or a tab (`beside` another page) with the note open. */
  const open = async (url = app.url, beside?: Page) => {
    const page = await (beside ? beside.context() : await app.browser.newContext()).newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=a.md`);
    await page.locator(".pm-doc").getByText("beta line").waitFor();
    return page;
  };
  return { ...app, hub, file, errors, open };
}

/** The caret at the end of the line that reads `line`. */
async function at(page: Page, line: string) {
  await page.locator(".pm-doc").getByText(line).click();
  await page.keyboard.press(END);
}
const type = (page: Page, text: string) => page.keyboard.type(text, { delay: 10 });
const shows = (page: Page, text: string) => page.locator(".pm-doc").getByText(text).waitFor({ timeout: 10_000 });
const question = (page: Page) => page.getByRole("dialog", { name: "a.md changed on disk" });
const read = (file: string) => fs.readFileSync(file, "utf8");
const file = (page: Page, name: string) =>
  page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });

for (const way of ["two windows", "two tabs on one server"] as const) {
  test(`${way} typing in different places keep both, and ask nothing`, { skip, timeout: 90_000 }, async () => {
    const t = await setup();
    try {
      const a = await t.open(),
        b = await t.open(t.url, way === "two tabs on one server" ? a : undefined);
      await at(a, "alpha line");
      await at(b, "beta line");
      await Promise.all([type(a, " from A"), type(b, " from B")]);
      await waitForFile(t.file, (s) => s.includes("alpha line from A") && s.includes("beta line from B"), 10_000);
      for (const p of [a, b]) {
        await shows(p, "alpha line from A");
        await shows(p, "beta line from B");
      }
      assert.equal(await question(a).count(), 0);
      assert.equal(await question(b).count(), 0);
      // the caret is where it was, in both
      await type(a, " and on");
      await waitForFile(t.file, (s) => s.includes("alpha line from A and on"), 10_000);
      await type(b, " too");
      await waitForFile(t.file, (s) => s.includes("beta line from B too"), 10_000);
      assert.equal(read(t.file), "# Shared\n\nalpha line from A and on\n\nmiddle line\n\nbeta line from B too\n");
      assert.deepEqual(t.errors, []);
    } finally {
      await t.close();
    }
  });
}

test("undo after a merge takes back what was typed here, never the other window's words", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.open();
    await at(a, "alpha line");
    // the other side's save lands while this one has unsaved typing
    await type(a, " mine");
    fs.writeFileSync(t.file, NOTE.replace("beta line", "beta line theirs"));
    await waitForFile(t.file, (s) => s.includes("alpha line mine") && s.includes("beta line theirs"), 10_000);
    await shows(a, "beta line theirs");
    await a.keyboard.press(`${MOD}+z`);
    await waitForFile(t.file, (s) => s.includes("beta line theirs") && !s.includes("mine"), 10_000);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

for (const pick of ["Keep mine", "Load from disk"] as const) {
  test(`the same line typed in two windows: both kept until picked; ${pick}`, {
    skip,
    timeout: 90_000,
  }, async () => {
    const t = await setup();
    try {
      const a = await t.open(),
        b = await t.open();
      await at(a, "middle line");
      await at(b, "middle line");
      await Promise.all([type(a, " from A"), type(b, " from B")]);
      // one window's save lands; the other one is asked
      const asked = await Promise.any(
        [a, b].map((p) =>
          question(p)
            .waitFor({ timeout: 10_000 })
            .then(() => p),
        ),
      );
      const [mine, theirs] = asked === a ? ["from A", "from B"] : ["from B", "from A"];
      // nothing is gone: theirs is in the file, mine in the editor
      await waitForFile(t.file, (s) => s.includes(`middle line ${theirs}`), 10_000);
      await shows(asked, `middle line ${mine}`);
      await question(asked).getByRole("button", { name: pick }).click();
      const won = pick === "Keep mine" ? mine : theirs;
      await waitForFile(t.file, NOTE.replace("middle line", `middle line ${won}`), 10_000);
      for (const p of [a, b]) await shows(p, `middle line ${won}`);
      if (pick === "Load from disk") {
        // mine is one Ctrl Z away
        await asked.locator(".pm-doc").getByText(`middle line ${won}`).click();
        await asked.keyboard.press(`${MOD}+z`);
        await shows(asked, `middle line ${mine}`);
      }
      assert.deepEqual(t.errors, []);
    } finally {
      await t.close();
    }
  });
}

test("Keep mine while no version can be made writes nothing and says why; with room again it works", {
  skip: skip || (process.platform === "win32" && "a shell script stands in for Git"),
  timeout: 90_000,
}, async () => {
  const bin = tempDir("mlc-twofull-"),
    disk = fullGit(bin),
    t = await setup();
  try {
    const a = await t.open();
    const checkpoint = () =>
      a.evaluate(async () => (await fetch("/api/versions/checkpoint", { method: "POST", body: "{}" })).json());
    await at(a, "middle line");
    disk.fill();
    await type(a, " mine");
    const theirs = NOTE.replace("middle line", "middle line theirs");
    fs.writeFileSync(t.file, theirs);
    await question(a).getByRole("button", { name: "Keep mine" }).click();
    await question(a)
      .getByRole("alert")
      .getByText(/the disk of your settings is full/)
      .waitFor({ timeout: 10_000 });
    assert.equal(read(t.file), theirs, "the other words are still there");
    await shows(a, "middle line mine");
    // Not now, typed on, asked again: still nothing written
    await question(a)
      .getByRole("button", { name: /^Not now/ })
      .click();
    await type(a, " too");
    await question(a).waitFor({ timeout: 10_000 });
    assert.equal(read(t.file), theirs);
    disk.room();
    // typed while the version is made: not asked again, and saved with it
    let go = () => {};
    const made = new Promise<void>((r) => (go = r));
    await a.route("**/api/versions/keep", async (r) => {
      await made;
      await r.continue();
    });
    await question(a).getByRole("button", { name: "Keep mine" }).click();
    await question(a).waitFor({ state: "detached" });
    await at(a, "middle line mine too");
    await type(a, " and on");
    await a.waitForTimeout(1500);
    assert.equal(await question(a).count(), 0, "no question while the answer is carried out");
    go();
    await waitForFile(t.file, NOTE.replace("middle line", "middle line mine too and on"), 10_000);
    await checkpoint();
    const { versions } = await a.evaluate(async () => (await fetch("/api/versions?path=a.md")).json());
    const texts = await a.evaluate(
      (ids) =>
        Promise.all(
          ids.map(async (id: string) => (await (await fetch(`/api/version-diff?id=${id}&path=a.md`)).json()).before),
        ),
      versions.map((v: { id: string }) => v.id),
    );
    assert.ok(texts.includes(theirs), "the other words are in a version");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
    disk.close();
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("Load from disk for a file that isn't shown: what was typed in it comes back with Ctrl Z", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    fs.writeFileSync(path.join(t.hub, "b.md"), "# Other\n\nsomething\n");
    const a = await t.open();
    await at(a, "middle line");
    await type(a, " mine");
    const theirs = NOTE.replace("middle line", "middle line theirs");
    fs.writeFileSync(t.file, theirs);
    await question(a)
      .getByRole("button", { name: /^Not now/ })
      .click();
    await file(a, "b.md").click();
    await question(a).getByRole("button", { name: "Load from disk" }).click();
    await question(a).waitFor({ state: "detached" });
    await file(a, "a.md").click();
    await shows(a, "middle line theirs");
    await at(a, "middle line theirs");
    await a.keyboard.press(`${MOD}+z`);
    await shows(a, "middle line mine");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("Not now saves neither and asks again on Ctrl S; another file in between keeps what was typed", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    fs.writeFileSync(path.join(t.hub, "b.md"), "# Other\n\nsomething\n");
    const a = await t.open();
    await at(a, "middle line");
    await type(a, " mine");
    const theirs = NOTE.replace("middle line", "middle line theirs");
    fs.writeFileSync(t.file, theirs);
    await question(a).waitFor({ timeout: 10_000 });
    await question(a)
      .getByRole("button", { name: /^Not now/ })
      .click();
    await question(a).waitFor({ state: "detached" });
    await a.waitForTimeout(1500);
    assert.equal(read(t.file), theirs);
    await a.keyboard.press(`${MOD}+s`);
    await question(a).waitFor({ timeout: 10_000 });
    await question(a)
      .getByRole("button", { name: /^Not now/ })
      .click();
    await question(a).waitFor({ state: "detached" });
    // another file, typed in, and back: what was typed here is still there, and still not written over theirs
    await file(a, "b.md").click();
    await question(a).waitFor({ timeout: 10_000 }); // leaving it saves: asked again
    await question(a)
      .getByRole("button", { name: /^Not now/ })
      .click();
    await at(a, "something");
    await type(a, " else");
    await waitForFile(path.join(t.hub, "b.md"), (s) => s.includes("something else"), 10_000);
    await file(a, "a.md").click();
    await shows(a, "middle line mine");
    assert.equal(read(t.file), theirs);
    await a.keyboard.press(`${MOD}+s`);
    await question(a).getByRole("button", { name: "Keep mine" }).click();
    await waitForFile(t.file, theirs.replace("theirs", "mine"), 10_000);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a slow server: another file shown while a save is out loses nothing and asks nothing", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    fs.writeFileSync(path.join(t.hub, "b.md"), "# Other\n\nsomething\n");
    const a = await t.open();
    await a.route("**/api/note?path=*", async (r) => {
      if (r.request().method() === "PUT") await new Promise((done) => setTimeout(done, 1500));
      await r.continue();
    });
    await at(a, "alpha line");
    await type(a, " one");
    await a.waitForTimeout(900); // the save is out
    await type(a, " two");
    await file(a, "b.md").click(); // its save waits behind the first
    await shows(a, "something");
    await file(a, "a.md").click();
    await shows(a, "alpha line one two");
    await at(a, "alpha line one two");
    await type(a, " three");
    await waitForFile(t.file, NOTE.replace("alpha line", "alpha line one two three"), 15_000);
    await a.waitForTimeout(3500); // no save still to come writes an older text back
    assert.equal(read(t.file), NOTE.replace("alpha line", "alpha line one two three"));
    assert.equal(await question(a).count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a slow server: typing on while a save is out is never taken for another's change", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.open();
    await a.route("**/api/note?path=*", async (r) => {
      if (r.request().method() === "PUT") await new Promise((done) => setTimeout(done, 1500));
      await r.continue();
    });
    await at(a, "alpha line");
    await type(a, " one");
    await a.waitForTimeout(900); // the save is out
    await type(a, " two");
    await a.waitForTimeout(900);
    await type(a, " three");
    await waitForFile(t.file, (s) => s.includes("alpha line one two three"), 15_000);
    assert.equal(await question(a).count(), 0);
    // and another's change while a save is out is merged
    await type(a, " four");
    await a.waitForTimeout(900);
    fs.writeFileSync(t.file, read(t.file).replace("beta line", "beta line theirs"));
    await type(a, " five");
    await waitForFile(
      t.file,
      (s) => s.includes("alpha line one two three four five") && s.includes("beta line theirs"),
      15_000,
    );
    await shows(a, "beta line theirs");
    assert.equal(await question(a).count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a slow server: a merge while a newer text waits its turn keeps both sides", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    fs.writeFileSync(path.join(t.hub, "b.md"), "# Other\n\nsomething\n");
    const a = await t.open();
    await a.route("**/api/note?path=*", async (r) => {
      if (r.request().method() === "PUT") await new Promise((done) => setTimeout(done, 1500));
      await r.continue();
    });
    await at(a, "alpha line");
    await type(a, " one");
    await a.waitForTimeout(900); // the save is out, and will be refused
    fs.writeFileSync(t.file, NOTE.replace("beta line", "beta line theirs"));
    await type(a, " two");
    await file(a, "b.md").click(); // its save waits behind the first
    const both = NOTE.replace("alpha line", "alpha line one two").replace("beta line", "beta line theirs");
    await waitForFile(t.file, both, 15_000);
    await a.waitForTimeout(3500);
    assert.equal(read(t.file), both);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

const freePort = () =>
  new Promise<number>((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => r(port));
    });
  });

test("two servers on one hub: different places merge, the same place asks", { skip, timeout: 120_000 }, async () => {
  const t = await setup();
  let other: ChildProcess | undefined;
  try {
    const port = await freePort();
    other = spawn(process.execPath, ["server/main.ts", t.hub, "--port", String(port)], {
      cwd: path.join(import.meta.dirname, ".."),
      // the first server's home and settings (startApp sets them), so both share the hub's lock
      env: process.env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      other!.stdout!.on("data", (d) => String(d).includes("Malachite:") && resolve());
      other!.on("exit", (code) => reject(new Error(`the second server exited: ${code}`)));
    });
    const a = await t.open(),
      b = await t.open(`http://127.0.0.1:${port}/`);
    await at(a, "alpha line");
    await at(b, "beta line");
    await Promise.all([type(a, " from A"), type(b, " from B")]);
    await waitForFile(t.file, (s) => s.includes("alpha line from A") && s.includes("beta line from B"), 10_000);
    for (const p of [a, b]) {
      await shows(p, "alpha line from A");
      await shows(p, "beta line from B");
    }
    await at(a, "middle line");
    await at(b, "middle line");
    await Promise.all([type(a, " A2"), type(b, " B2")]);
    const asked = await Promise.any(
      [a, b].map((p) =>
        question(p)
          .waitFor({ timeout: 10_000 })
          .then(() => p),
      ),
    );
    await shows(asked, asked === a ? "middle line A2" : "middle line B2");
    assert.ok(read(t.file).includes(asked === a ? "middle line B2" : "middle line A2"));
    assert.deepEqual(t.errors, []);
  } finally {
    other?.kill();
    await t.close();
  }
});

test("Edit source and a text file merge another program's change too", { skip, timeout: 90_000 }, async () => {
  const t = await setup();
  try {
    const csv = path.join(t.hub, "d.csv");
    fs.writeFileSync(csv, "a,b\n1,2\n3,4\n5,6\n");
    const a = await t.open();
    for (const [name, file, mine, theirs] of [
      ["a.md", t.file, "alpha line", "beta line"],
      ["d.csv", csv, "1,2", "5,6"],
    ] as const) {
      await a.goto(`${t.url}?open=${name}&mode=edit`);
      const src = a.locator(".cm-content").first();
      await src.getByText(mine).click();
      await a.keyboard.press(END);
      await type(a, "XY");
      fs.writeFileSync(file, read(file).replace(theirs, `${theirs}Z`));
      await waitForFile(file, (s) => s.includes(`${mine}XY`) && s.includes(`${theirs}Z`), 10_000);
      await src.getByText(`${theirs}Z`).waitFor();
      await type(a, "W"); // the caret stayed
      await waitForFile(file, (s) => s.includes(`${mine}XYW`) && s.includes(`${theirs}Z`), 10_000);
    }
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("without crypto.subtle (plain http from another computer) a save works, and merges", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    const context = await t.browser.newContext();
    await context.addInitScript(() => Object.defineProperty(crypto, "subtle", { value: undefined }));
    const a = await context.newPage();
    a.on("pageerror", (e) => t.errors.push(String(e)));
    await a.goto(`${t.url}?open=a.md`);
    await shows(a, "beta line");
    assert.equal(await a.evaluate(() => typeof crypto.subtle), "undefined");
    await at(a, "alpha line");
    await type(a, " typed");
    await waitForFile(t.file, NOTE.replace("alpha line", "alpha line typed"), 10_000);
    // the file written by another: the hub takes the page's hash of the text for its own
    fs.writeFileSync(t.file, read(t.file).replace("beta line", "beta line theirs"));
    await type(a, " more");
    await waitForFile(t.file, (s) => s.includes("alpha line typed more") && s.includes("beta line theirs"), 10_000);
    assert.equal(await question(a).count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

/** The app behind a proxy that holds the first save 3 s on its way; every other request passes at once. `arrived`: the
 *  proxy has that save; `answered`: what the hub said to it, when it got there. */
async function holdingProxy(url: string) {
  const to = new URL(url);
  let first = true;
  let arrived!: () => void;
  let answered!: (status: number) => void;
  const got = {
    arrived: new Promise<void>((done) => (arrived = done)),
    answered: new Promise<number>((done) => (answered = done)),
  };
  const server = http.createServer((req, res) => {
    const held = first && req.method === "PUT" && !!req.url?.startsWith("/api/note?");
    if (held) first = false;
    const chunks: Buffer[] = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      const pass = () => {
        const headers = { ...req.headers, host: to.host, ...(req.headers.origin ? { origin: to.origin } : {}) };
        const out = http.request(
          { host: to.hostname, port: to.port, method: req.method, path: req.url, headers },
          (r) => {
            if (held) answered(r.statusCode!);
            res.writeHead(r.statusCode!, r.headers);
            r.pipe(res);
          },
        );
        out.on("error", () => res.destroy());
        out.end(Buffer.concat(chunks));
      };
      if (!held) return pass();
      arrived();
      setTimeout(pass, 3000);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    ...got,
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

for (const gone of [false, true]) {
  const name = gone ? "its window closed meanwhile" : "its window still there";
  test(`a save held 3 s on its way and overtaken by a later one is refused, ${name}`, {
    skip,
    timeout: 90_000,
  }, async () => {
    const t = await setup();
    const proxy = await holdingProxy(t.url);
    try {
      const a = await t.open(proxy.url),
        b = await t.open();
      await at(a, "alpha line");
      await at(b, "alpha line");
      await type(a, " older");
      await proxy.arrived;
      if (gone) await a.close();
      await type(b, " newest");
      const newest = NOTE.replace("alpha line", "alpha line newest");
      await waitForFile(t.file, newest, 2500);
      assert.equal(await proxy.answered, 409, "the text it was made on is gone");
      await b.waitForTimeout(1500);
      assert.equal(read(t.file), newest);
      // the window that sent it still holds its words, and asks
      if (!gone) await question(a).waitFor();
      assert.deepEqual(t.errors, []);
    } finally {
      proxy.close();
      await t.close();
    }
  });
}
