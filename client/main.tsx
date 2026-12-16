// Malachite's page: the kit's styles, then the app's own (client/app.css), then the app.
import "@paperboatlab/ui/tokens.css";
import "@paperboatlab/ui/ui.css";
import "prosemirror-view/style/prosemirror.css";
import "./app.css";
import "./plainHttp.ts"; // before the kit asks for a clipboard
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { writeStored } from "@paperboatlab/ui";
import { loadSettings } from "@paperboatlab/ui/workspace";
import { App } from "./App.tsx";
import { settingsIO } from "./api.ts";

document.documentElement.dataset.app = "malachite";
// the settings first (theme, size: the first frame has them), then the app; the editor's old copy here goes
// (malachite.toml was its source, and loadSettings moves that)
writeStored("malachite.editor", null);
void loadSettings(settingsIO).then((settings) =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App settings={settings} />
    </StrictMode>,
  ),
);
