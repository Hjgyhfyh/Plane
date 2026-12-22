import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BackupImport } from "../../BackupImport.jsx";
import "../../theme.css";
import "../../style.css";

window.__harness = { added: [], dropHandled: 0, setBusy: () => {}, setIncomingFiles: () => {} };

function Harness() {
  const [busy, setBusy] = useState(false);
  const [incomingFiles, setIncomingFiles] = useState(null);
  useEffect(() => {
    window.__harness.setBusy = setBusy;
    window.__harness.setIncomingFiles = setIncomingFiles;
  }, []);
  return React.createElement(BackupImport, {
    incomingFiles,
    onDropHandled: () => {
      window.__harness.dropHandled++;
      setIncomingFiles(null);
    },
    busy,
    setBusy,
    onAdded: (...args) => {
      window.__harness.added.push(args);
    },
  });
}

createRoot(document.getElementById("root")).render(React.createElement(Harness));
