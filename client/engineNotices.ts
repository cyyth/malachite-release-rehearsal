// What the container engine says in this app: the kit's toasts (Podman starting, failing, lacking its machine, a lease that
// runs natively on a Mac, an emulated runtime), from paperboatd's events the server sends on as `{type: "runtime"}`.
import { engineEventOf, type EngineEvent } from "@paperboatlab/ui";

/** A failed download is the session's own toast (`malachite.msg.session-not-started`, which carries the engine's last line),
 *  so the kit's second one for it is left out. */
export const pickEngine = (msg: unknown): EngineEvent | undefined => {
  const e = engineEventOf(msg);
  return e?.event === "runtime.pull_failed" ? undefined : e;
};
