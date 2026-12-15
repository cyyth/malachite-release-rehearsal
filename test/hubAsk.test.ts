// The words of a hub's packages as it opens
//: the question for a hub that isn't yours, and the toasts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askLines,
  clashToast,
  failedToast,
  fromWords,
  installedToast,
  removeLines,
  unreadToast,
} from "../client/hubAsk.ts";

const ask = [
  {
    name: "mytools",
    version: "0.2.0",
    update: false,
    adds: "subsystems for Simplicial, a Julia package",
    native: false,
    ticked: true,
  },
  { name: "pumpkit", version: "0.1.0", update: false, adds: "a toolkit for Simplicial", native: true, ticked: false },
];

test("the question: who made the hub, a row each, the native-code line, and the keys", () => {
  const w = askLines("Pump study", "Mara Lind", ask, ["mytools"]);
  assert.equal(w.title, "Pump study brings 2 packages");
  assert.equal(
    w.text,
    "This hub was made by Mara Lind. Its packages install for you, like any package, and stay after the hub closes. They come from the hub's folder, not an index, so nobody has checked them.",
  );
  assert.deepEqual(w.rows, [
    {
      name: "mytools",
      head: "mytools 0.2.0",
      sub: "packages/mytools · subsystems for Simplicial, a Julia package · unverified",
    },
    { name: "pumpkit", head: "pumpkit 0.1.0", sub: "packages/pumpkit · a toolkit for Simplicial · unverified" },
  ]);
  assert.equal(
    w.native,
    "A toolkit is native code: it is built and runs on this computer with your rights. Install it only if you trust Mara Lind.",
  );
  assert.equal(w.trust, "Trust this hub: install and update its packages without asking");
  assert.equal(w.go, "Install 1 and open");
  assert.equal(w.skip, "Open without them");
  assert.equal(askLines("Pump study", "", ask.slice(0, 1), []).go, "Open", "nothing ticked: it only opens");
  assert.equal(askLines("Pump study", "", ask.slice(0, 1), ["mytools"]).title, "Pump study brings 1 package");
  assert.match(askLines("Pump study", "", ask, []).text, /^This hub was made elsewhere\. /);
  assert.equal(
    askLines("Pump study", "", ask, []).native,
    "A toolkit is native code: it is built and runs on this computer with your rights. Install it only if you trust who made this hub.",
  );
  assert.equal(askLines("Pump study", "Mara Lind", ask.slice(0, 1), []).native, undefined, "no toolkit, no line");
});

test("the toasts: installed or updated from the hub, a clash that changed nothing, a refusal", () => {
  assert.deepEqual(installedToast("Pump study", { name: "mytools", version: "0.2.0", update: false, addons: 2 }), {
    id: "malachite.msg.hub-package-installed",
    title: "mytools 0.2.0 installed from hub Pump study",
    detail: "2 app packages",
  });
  assert.deepEqual(installedToast("Pump study", { name: "mytools", version: "0.3.0", update: true, addons: 1 }), {
    id: "malachite.msg.hub-package-updated",
    title: "mytools updated to 0.3.0 from hub Pump study",
    detail: "the hub changed it · 1 app package",
  });
  assert.equal(fromWords("git:https://github.com/ana/mytools"), "git (github.com/ana/mytools)");
  assert.equal(fromWords("index:paperboat-index"), "the index paperboat-index");
  assert.equal(fromWords("/home/ana/src/mytools"), "/home/ana/src/mytools");
  assert.equal(fromWords(null), "elsewhere");
  assert.deepEqual(
    clashToast("Pump study", { name: "mytools", have: "0.4.0", from: "git:https://github.com/ana/mytools" }),
    {
      id: "malachite.msg.hub-package-clash",
      title: "mytools from Pump study isn't installed",
      detail: "you have mytools 0.4.0 from git (github.com/ana/mytools) · nothing was changed",
    },
  );
  assert.deepEqual(
    failedToast("Pump study", {
      name: "broken",
      version: "1.0.0",
      why: "paperboat package install: broken can't be installed: it needs Polynomials 4",
    }),
    {
      id: "malachite.msg.hub-package-failed",
      title: "broken 1.0.0 from hub Pump study isn't installed",
      detail: "broken can't be installed: it needs Polynomials 4 · nothing was changed",
    },
  );
});

test("removing a hub: the question, a row per package only it brought, and what stays", () => {
  const w = removeLines("Pump study", {
    remove: [{ name: "mytools", version: "0.3.0" }],
    stays: [{ name: "optimization", why: "you installed it yourself" }],
  });
  assert.equal(w.title, "Remove Pump study from your hubs?");
  assert.equal(w.text, "Its folder stays on disk; only Malachite's list forgets it.");
  assert.deepEqual(w.rows, [
    {
      name: "mytools",
      head: "Also remove mytools 0.3.0",
      sub: "only this hub brought it; nothing else you have needs it",
    },
  ]);
  assert.deepEqual(w.stays, ["optimization stays: you installed it yourself."]);
  assert.equal(w.go, "Remove");
});

test("a CLI with no package command says to update Paperboat, not to fix hub.toml (#386)", () => {
  assert.deepEqual(unreadToast("work", new Error("no command 'package' · paperboat help lists them")), {
    id: "malachite.msg.hub-packages-old-cli",
    title: "work's packages can't be checked",
    detail:
      "this Paperboat has no package command (no command 'package') · update Paperboat; the hub opens without them",
  });
});

test("a hub.toml [packages] Paperboat can't read says so as the hub opens, in the CLI's words", () => {
  assert.deepEqual(
    unreadToast("Pump study", new Error("paperboat package check: qa-humanize: '^1.0' isn't a range Paperboat reads")),
    {
      id: "malachite.msg.hub-packages-unreadable",
      title: "Pump study's packages can't be read",
      detail:
        "qa-humanize: '^1.0' isn't a range Paperboat reads · fix [packages] in .malachite/hub.toml; the hub opens without them",
    },
  );
});
