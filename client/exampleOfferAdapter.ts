import type { Example, ExampleOfferAdapter, ExampleOfferStep } from "@paperboatlab/ui";
import type { PackageOffer } from "./state/dialogs.ts";

export type ExampleOfferEffects = {
  install: (offer: PackageOffer) => Promise<Example[]>;
  open: (offer: PackageOffer) => Promise<unknown>;
  installing: (offer: PackageOffer) => number;
  installed: (offer: PackageOffer, toastId: number, examples: Example[]) => void;
  failed: (offer: PackageOffer, toastId: number, cause: unknown) => void;
  openFailed?: (cause: unknown) => void;
};

const words = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createExampleOfferAdapter(offer: PackageOffer, effects: ExampleOfferEffects): ExampleOfferAdapter {
  return {
    install: async () => {
      const toastId = effects.installing(offer);
      try {
        effects.installed(offer, toastId, await effects.install(offer));
      } catch (cause) {
        effects.failed(offer, toastId, cause);
        throw cause;
      }
    },
    open: async () => {
      await effects.open(offer);
    },
    error: (cause, step: ExampleOfferStep) => {
      if (step === "open") effects.openFailed?.(cause);
      return words(cause);
    },
  };
}
