import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Workspace } from "./workspace/store";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);

Workspace.open()
  .then((workspace) => {
    window.addEventListener("beforeunload", () => void workspace.flush());
    root.render(
      <StrictMode>
        <App workspace={workspace} />
      </StrictMode>,
    );
  })
  .catch((err: unknown) => {
    root.render(<pre className="fatal">Could not open the workspace: {String(err)}</pre>);
  });
