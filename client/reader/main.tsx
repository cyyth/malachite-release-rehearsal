// Malachite reader's page (/reader/, dist/reader/): the kit's styles, Malachite's own (a note reads as it does in
// the app), then the reader.
import "@paperboatlab/ui/tokens.css";
import "@paperboatlab/ui/ui.css";
import "../app.css";
import "../plainHttp.ts"; // before the kit asks for a clipboard
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ReaderApp } from "./ReaderApp.tsx";

document.documentElement.dataset.app = "malachite";
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReaderApp />
  </StrictMode>,
);
