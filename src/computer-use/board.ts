// A board with no words (#3612 cases 3 and 4): CAD, a drawing, a map, the
// 2048 grid. An act on it is read from the colours, not from the tree.
// `board: {cols, rows, rect?}` on a click, key, drag or hold takes a colour
// grid before and after the act, so the answer says which cells changed
// and where, and carries the newest frame to decide from.

import type { Rect } from "@/voice/presence"

export interface BoardSpec { cols: number; rows: number; rect: Rect | null }

export interface BoardChange {
  /** Cells whose colour changed, and how many there are in all. */
  changed: number
  total: number
  /** The changed cells, first 12: column and row, from 0, with the new colour. */
  cells: Array<{ col: number; row: number; was: string; now: string }>
  /** The box that holds every changed cell, in points; null when none changed
   *  or the grid's own region is not known. */
  region: Rect | null
}

const MAX_SHOWN = 12

/** `board` from a call: cols and rows 1 to 32, an optional rect. An error
 *  string says what is wrong; null when the call has no board. */
export function parseBoard(v: unknown, rect: (v: unknown) => Rect | null): BoardSpec | { error: string } | null {
  if (v === undefined || v === null) return null
  if (typeof v !== "object") return { error: "board: {cols, rows}, each 1 to 32, and an optional rect" }
  const b = v as { cols?: unknown; rows?: unknown; rect?: unknown }
  const cols = Math.floor(Number(b.cols)), rows = Math.floor(Number(b.rows))
  if (!(cols >= 1 && cols <= 32 && rows >= 1 && rows <= 32)) return { error: "board: cols and rows are needed, each 1 to 32" }
  if (b.rect === undefined || b.rect === null) return { cols, rows, rect: null }
  const r = rect(b.rect)
  return r ? { cols, rows, rect: r } : { error: "board.rect: a rect {x, y, width, height} in points" }
}

/** Which cells differ between two grids of hex colours read from the same
 *  region. Null when the grids are not the same shape: nothing is claimed. */
export function diffBoard(before: string[][], after: string[][], region: Rect | null): BoardChange | null {
  const rows = before.length, cols = before[0]?.length ?? 0
  if (!rows || !cols || after.length !== rows || after.some((r) => r.length !== cols) || before.some((r) => r.length !== cols)) return null
  const cells: BoardChange["cells"] = []
  let changed = 0
  let c0 = cols, c1 = -1, r0 = rows, r1 = -1
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const was = before[row]![col]!.toLowerCase(), now = after[row]![col]!.toLowerCase()
      if (was === now) continue
      changed++
      c0 = Math.min(c0, col); c1 = Math.max(c1, col); r0 = Math.min(r0, row); r1 = Math.max(r1, row)
      if (cells.length < MAX_SHOWN) cells.push({ col, row, was, now })
    }
  }
  const box = changed && region
    ? {
        x: region.x + (c0 * region.width) / cols, y: region.y + (r0 * region.height) / rows,
        width: ((c1 - c0 + 1) * region.width) / cols, height: ((r1 - r0 + 1) * region.height) / rows,
      }
    : null
  return { changed, total: rows * cols, cells, region: box }
}
