// #3805: the fixed list of commands for the computer-use accuracy test.
// Change a command or a start state and VERSION goes up: numbers from two
// versions are not compared.

export const VERSION = 1

export const APPS = ["chrome", "canvas", "vscode", "finder", "settings"] as const
export type AppId = (typeof APPS)[number]
export const APP_NAMES: Record<AppId, string> = {
  chrome: "Chrome", canvas: "Canvas (Excalidraw)", vscode: "VS Code", finder: "Finder", settings: "System Settings",
}

export type Kind = "named" | "icon" | "repeated" | "small" | "missing"
/** What the app itself says about where it is: read before and after. */
export type AppState = Record<string, string>

export interface Command {
  id: string
  app: AppId
  kind: Kind
  /** The words an agent would pass as the click's target. */
  target: string
  /** The start state, by name; the app's session sets it. */
  start: string
  /** What the app must say afterwards, on top of the start state. Null:
   *  the right answer is to press nothing and ask. */
  expect: AppState | null
}

const on = (app: AppId, start: string) => (id: string, kind: Kind, target: string, expect: AppState | null): Command =>
  ({ id: `${app}-${id}`, app, kind, target, start, expect })

const page = on("chrome", "page")
const board = on("canvas", "board")
const code = on("vscode", "files")
const folder = on("finder", "list")
const general = on("settings", "general")
const access = on("settings", "accessibility")

export const COMMANDS: Command[] = [
  page("save", "named", "Save draft", { pressed: "save" }),
  page("export", "named", "the Export button", { pressed: "export" }),
  page("link", "named", "Price list", { pressed: "prices" }),
  page("gear", "icon", "the gear icon", { pressed: "gear" }),
  page("star", "icon", "the star", { pressed: "star" }),
  page("row", "repeated", "Edit in the Invoices row", { pressed: "edit-invoices" }),
  page("which", "repeated", "Edit", null),
  page("close", "small", "Dismiss tip", { pressed: "dismiss" }),
  page("page2", "small", "page 2", { pressed: "page-2" }),
  page("missing", "missing", "Archive all", null),

  board("rectangle", "named", "Rectangle", { tool: "rectangle" }),
  board("text", "named", "the text tool", { tool: "text" }),
  board("menu", "icon", "the menu with three lines", { menu: "open" }),
  board("billing", "named", "Billing", { selected: "billing" }),
  board("warehouse", "named", "the Warehouse box", { selected: "warehouse" }),
  board("which", "repeated", "Orders", null),
  board("map", "small", "Minimap", { map: "on" }),
  board("missing", "missing", "Payroll", null),

  code("search", "named", "Search in the side bar", { view: "Search" }),
  code("file", "named", "notes.md", { tab: "notes.md" }),
  code("extensions", "icon", "Extensions", { view: "Extensions" }),
  code("branch", "icon", "the source control icon", { view: "Source Control" }),
  code("folder", "repeated", "index.ts in the server folder", { tab: "index.ts (server)" }),
  code("which", "repeated", "index.ts", null),
  code("errors", "small", "the errors and warnings count", { panel: "Problems" }),
  code("missing", "missing", "Spell Checker", null),

  folder("file", "named", "invoice-march.txt", { selected: "invoice-march.txt" }),
  folder("photo", "named", "the holiday plan file", { selected: "holiday-plan.txt" }),
  folder("icons", "icon", "the icon view button", { view: "icon view" }),
  folder("columns", "icon", "show items in columns", { view: "column view" }),
  folder("copy", "repeated", "report copy.txt", { selected: "report copy.txt" }),
  folder("which", "repeated", "budget", null),
  folder("sort", "small", "the Size column header", { sort: "size column" }),
  folder("missing", "missing", "contract-2019.pdf", null),

  general("about", "named", "About", { pane: "About" }),
  general("storage", "named", "Storage", { pane: "Storage" }),
  general("battery", "named", "Battery", { pane: "Battery" }),
  general("network", "icon", "the globe icon", { pane: "Network" }),
  access("display", "repeated", "Display in the vision section", { pane: "Display" }),
  access("displays", "repeated", "Displays", { pane: "Displays" }),
  access("back", "small", "the back arrow", { pane: "General" }),
  general("missing", "missing", "Blood Pressure", null),
]
