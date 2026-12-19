import type http from "node:http";
import { SIGN_IN_PATH, sendSignInPage, sendSignInStatusPage } from "@paperboatlab/ui/sign-in-server";

export const SIGN_IN = SIGN_IN_PATH;
export type Wrong = { status: number; code?: string; noName?: string; name?: string; wait?: number };

// Standalone shares retain the original anonymous landing page. Paperboat names the hub on its gateway.
export function signInPage(res: http.ServerResponse, w: Wrong = { status: 401 }) {
  sendSignInPage(res, {
    headers: { "referrer-policy": "same-origin" },
    status: w.status,
    codeError: w.code,
    nameError: w.noName,
    displayName: w.name,
    retryAfter: w.wait,
    intro: "A shared hub. The code is in the terminal where Malachite was started.",
    submitLabel: "Open the hub",
  });
}
export const closedPage = (res: http.ServerResponse) =>
  sendSignInStatusPage(res, {
    message: "The hub isn't open on the computer that shares it. Ask for it to be opened there.",
    action: { label: "Try again", href: "/" },
  });
