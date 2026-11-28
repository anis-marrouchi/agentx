/** Whether `platform` (this machine by default) is macOS. Callers outside
 *  src/native ask here instead of naming the OS (#1062). */
export function isMacOS(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin"
}
