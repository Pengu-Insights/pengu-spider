// The only things the page can ask the desktop shell for.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pengu", {
  stdio: () => ipcRenderer.invoke("stdio"),
  reveal: (path) => ipcRenderer.invoke("reveal", path),
  onOpenAgent: (cb) => { ipcRenderer.on("open-agent", () => cb()); },
});
