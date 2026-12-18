// The welcome page's only link to the app (sandboxed preload): it may read
// the switches, ask for one, start "See it work", and close. Nothing else.

import { contextBridge, ipcRenderer } from "electron"

contextBridge.exposeInMainWorld("agentxWelcome", {
  state: (): Promise<unknown> => ipcRenderer.invoke("welcome:state"),
  allow: (grant: "microphone" | "accessibility" | "screen"): Promise<void> => ipcRenderer.invoke("welcome:allow", grant),
  tour: () => ipcRenderer.send("welcome:tour"),
  done: () => ipcRenderer.send("welcome:done"),
  close: () => ipcRenderer.send("welcome:close"),
})
