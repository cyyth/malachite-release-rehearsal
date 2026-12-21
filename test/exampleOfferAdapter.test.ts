import assert from "node:assert/strict";
import { test } from "node:test";
import type { Example } from "@paperboatlab/ui";
import { createExampleOfferAdapter } from "../client/exampleOfferAdapter.ts";
import type { PackageOffer } from "../client/state/dialogs.ts";

const offer: PackageOffer = { id: "malachite/tank-lab", name: "Tank Lab", pkg: "tank-tools", version: "0.4.0" };

test("the Malachite example adapter refreshes examples, keeps install progress, and opens the accepted offer", async () => {
  const calls: string[] = [],
    shown: string[] = [],
    examples = [{ id: offer.id, name: offer.name }] as Example[];
  let refreshed: Example[] = [];
  const adapter = createExampleOfferAdapter(offer, {
    install: async (selected) => {
      calls.push("install:" + selected.pkg + "@" + selected.version);
      return examples;
    },
    open: async (selected) => {
      calls.push("open:" + selected.id);
    },
    installing: (selected) => {
      shown.push("installing:" + selected.name);
      return 23;
    },
    installed: (selected, id, list) => {
      assert.equal(id, 23);
      refreshed = list;
      shown.push("installed:" + selected.name);
    },
    failed: () => assert.fail("successful installation must not use the failure path"),
  });

  await adapter.install();
  assert.deepEqual(refreshed, examples);
  assert.deepEqual(shown, ["installing:Tank Lab", "installed:Tank Lab"]);
  await adapter.open();
  assert.deepEqual(calls, ["install:tank-tools@0.4.0", "open:malachite/tank-lab"]);
});

test("an open failure is surfaced to Malachite without invoking install again on retry", async () => {
  const calls: string[] = [],
    failures: unknown[] = [];
  const openError = new Error("destination refused");
  let failOnce = true;
  const adapter = createExampleOfferAdapter(offer, {
    install: async () => {
      calls.push("install");
      return [];
    },
    open: async () => {
      calls.push("open");
      if (failOnce) {
        failOnce = false;
        throw openError;
      }
    },
    installing: () => 1,
    installed: () => {},
    failed: () => assert.fail("successful installation must not use the failure path"),
    openFailed: (cause) => failures.push(cause),
  });

  await adapter.install();
  await assert.rejects(adapter.open(), /destination refused/);
  const message = adapter.error?.(openError, "open");
  assert.equal(message, "destination refused");
  await adapter.open();
  assert.deepEqual(calls, ["install", "open", "open"]);
  assert.equal(failures.length, 1);
});

test("an install failure stays a rejected install step and keeps its app toast callback", async () => {
  const calls: string[] = [],
    shown: string[] = [],
    cause = new Error("package manager refused");
  const adapter = createExampleOfferAdapter(offer, {
    install: async () => {
      calls.push("install");
      throw cause;
    },
    open: async () => {
      calls.push("open");
    },
    installing: () => 9,
    installed: () => assert.fail("failed installation must not update the example list"),
    failed: (selected, id, error) => shown.push(`${selected.pkg}:${id}:${String(error)}`),
  });

  await assert.rejects(adapter.install(), /package manager refused/);
  assert.equal(adapter.error?.(cause, "install"), "package manager refused");
  assert.deepEqual(calls, ["install"]);
  assert.deepEqual(shown, ["tank-tools:9:Error: package manager refused"]);
});
