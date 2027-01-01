// The picture inside the orb (#3941): Lumen's own page, shown in a frame of the
// orb's page, so the two are one shape in one window. Lumen says that it is
// joined (lumen.ts); otherwise it keeps its own window and nothing here runs.
//
// The frame may open this one address only, has no microphone (main.ts) and no
// link to AgentX but the words below.

import { ipcMain, type WebContents, type WebFrameMain } from "electron"

const SAYS = ["small", "window", "full", "esc", "new", "playing", "quiet"]

export interface PictureOptions {
  url: string
  /** The address to show now, "" while Lumen is not joined. */
  shown: () => string
  isOrb: (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean
  isOrbContents: (wc: WebContents) => boolean
  send: (channel: string, ...args: unknown[]) => void
  /** The orb's window takes the keyboard: something is typed in the picture. */
  focus: () => void
}

/** True for a page of `url`'s own server. */
export function isAt(url: string, page: string): boolean {
  try {
    return new URL(page).origin === new URL(url).origin
  } catch {
    return false
  }
}

const pictureOf = (wc: WebContents, url: string): WebFrameMain | undefined => wc.mainFrame.frames.find((f) => isAt(url, f.url))

export function setupPicture(o: PictureOptions): void {
  ipcMain.handle("orb:picture", (e) => (o.isOrb(e) ? o.shown() : ""))
  ipcMain.on("orb:picture-says", (e, what: unknown) => {
    const from = e.senderFrame
    if (!o.isOrbContents(e.sender) || !from || from.parent !== e.sender.mainFrame || !isAt(o.url, from.url)) return
    if (what === "key") o.focus()
    else if (typeof what === "string" && SAYS.includes(what)) o.send("orb:picture-said", what)
  })
  ipcMain.on("orb:picture-look", (e, size: unknown) => {
    if (!o.isOrb(e)) return
    const look = size === "full" ? "full" : size === "picture" ? "window" : "orb"
    pictureOf(e.sender, o.url)?.executeJavaScript(`window.looks?.("${look}")`).catch(() => {}) // gone meanwhile
  })
}
