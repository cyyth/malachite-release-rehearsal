// The routes of live editing (live.ts): a window joins the note it shows, sends the steps it made, says it is still
// there, leaves, keeps the words it typed where somebody else deleted, and asks for the note to be saved now. Every
// one answers only the window that
// opened its stream, and only for whoever is signed in (whoActs; the hub's author without a sign-in). A hub that isn't
// shared has none of this: its notes are saved as they always were.
import { say } from "../../shared/messages.ts";
import { HubError } from "../hub.ts";
import type { Live } from "../live.ts";
import { whoActs } from "../who.ts";
import type { HubCtx, Routes } from "./context.ts";

const live = (l: Live | undefined): Live => {
  if (!l) throw new HubError(say("malachite.msg.live-off"), 404);
  return l;
};

export const liveRoutes: Routes<HubCtx> = {
  "POST /api/live/join": async ({ body, live: l }) => live(l).join(body, whoActs() ?? null),
  "POST /api/live/steps": async ({ body, live: l }) => live(l).steps(body, whoActs() ?? null),
  "POST /api/live/keep": async ({ body, live: l }) => live(l).keep(body, whoActs() ?? null),
  "POST /api/live/here": async ({ body, live: l }) => live(l).here(body, whoActs() ?? null),
  "POST /api/live/leave": async ({ body, live: l }) => live(l).leave(body, whoActs() ?? null),
  "POST /api/live/save": async ({ body, live: l }) => live(l).save(body, whoActs() ?? null),
};
