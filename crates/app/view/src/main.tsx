import "@fontsource-variable/inter";
import "./design.css";
import "./themes.css";
import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { ReadOnlyBoard } from "./board/Board";
import { BoardSettingsProvider } from "./board/BoardSettings";
import { PreviewBoard } from "./component";
import { Frame } from "./frame/Frame";
import { startTheme } from "./frame/Theme";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no element with the id root");
}
startTheme();
createRoot(root).render(
  <StrictMode>
    <Suspense>
      <BoardSettingsProvider>
        <PreviewBoard value={ReadOnlyBoard}>
          <Frame />
        </PreviewBoard>
      </BoardSettingsProvider>
    </Suspense>
  </StrictMode>,
);
