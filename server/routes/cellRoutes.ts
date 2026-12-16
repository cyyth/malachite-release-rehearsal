// Running cells in the open hub: run, run all, clear, interrupt, restart, and asking a runtime.
import path from "node:path";
import { HubError } from "../hub.ts";
import type { Lang } from "../../shared/langs.ts";
import { parse } from "../note.ts";
import { say } from "../../shared/messages.ts";
import type { HubCtx, Routes } from "./context.ts";

const lang = (l: unknown): Lang => {
  if (l === "julia" || l === "python") return l;
  throw new HubError(say("malachite.msg.bad-request", { why: "lang is julia or python" }));
};

export const cellRoutes: Routes<HubCtx> = {
  "POST /api/run": async ({ body, sessions }) => sessions.run(String(body.path), String(body.hash)),
  "POST /api/clear": async ({ body, hub, sessions }) => {
    // a run card's Clear output; an example's is in its state folder, as its runs are
    const p = String(body.path),
      n = parse(hub.read(p), path.basename(p, ".md"));
    if (n.props.sealed) throw new HubError(say("malachite.msg.sealed-cards", { path: p }), 409);
    sessions.clear(typeof n.props.id === "string" ? n.props.id : p, String(body.file));
    return {};
  },
  "POST /api/run-all": async ({ body, sessions }) => sessions.runAll(String(body.path)),
  "POST /api/interrupt": async ({ body, sessions }) => await sessions.interrupt(lang(body.lang)),
  "POST /api/restart": async ({ body, sessions }) => sessions.restart(lang(body.lang)),
  "POST /api/machine": async ({ sessions }) => await sessions.makeMachine(),
  "GET /api/runtimes": async ({ sessions }) => await sessions.peek(),
  "POST /api/ask": async ({ body, sessions }) => await sessions.ask(lang(body.lang), String(body.op), body.args ?? {}),
};
