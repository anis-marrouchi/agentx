// --- Answers that come with a visual (#3967) ---
//
// The one place that holds the rule ("would a visual help them understand
// this?"), the guide from content to visual, and the check of each drawing an
// agent sends. Spoken answers, the Hub chat and live talks read it from here;
// nothing is copied into workspaces.
//
// A spoken answer carries its drawing in the `draw` field of the `agentx:ui`
// block at its end (src/channels/ui-directive.ts). The voice never waits for
// it: the words go out as soon as the block starts, the drawing follows, and
// one that is late or refused is left out.
//
// Pure, without imports: src/hub/shell/answer-parts.tsx may read it too.

/** What can be drawn on spoken words, with how many parts. Lumen's own list is
 *  apps/desktop/resources/lumen/drawing.mjs; test/visual-answers.test.ts keeps both in step. */
export const DRAW_KINDS = {
  steps: [2, 5], flow: [2, 5], time: [2, 5], ring: [3, 6], tree: [3, 6], versus: [2, 8],
  bars: [2, 6], curve: [1, 8], number: [1, 3], check: [2, 6], sketch: [2, 16], code: [1, 10], math: [1, 8], live: [1, 4], vary: [1, 3], card: [1, 4], diagram: [1, 24], solid: [1, 6], geometry: [1, 8],
} as const satisfies Record<string, readonly [number, number]>

/** What a drawing that can be played with is made of (#3980), by its model. */
export const LIVE_PARTS: Record<string, readonly string[]> = { hill: ["hill", "ball", "edge", "ground"] }

/** Each solid with its sizes and its parts (#3988), and what a cylinder around a sphere adds. As in Lumen's solid-data.mjs. */
export const SOLIDS: Record<string, { sizes: readonly string[]; parts: readonly string[] }> = {
  sphere: { sizes: ["r"], parts: ["shape", "volume", "cut", "radius", "surface"] },
  cylinder: { sizes: ["r", "h"], parts: ["shape", "volume", "cut", "radius", "height", "side", "base"] },
  cone: { sizes: ["r", "h"], parts: ["shape", "volume", "cut", "radius", "height", "slant", "side", "base"] },
  cube: { sizes: ["a"], parts: ["shape", "volume", "cut", "edge", "face"] },
  pyramid: { sizes: ["a", "h"], parts: ["shape", "volume", "cut", "edge", "height", "slant", "side", "base"] },
}
export const SOLID_AROUND: readonly string[] = ["around", "height", "side", "band"]

/** The figures of plane geometry (#3988), their corners and the sizes each can be given; how a further point is found; what a part can be. As in Lumen's
 *  geometry-data.mjs, which works out every place and value and refuses what does not fit together. */
export const FIGURES: Record<string, { corners: string; given: readonly string[] }> = {
  triangle: { corners: "ABC", given: ["AB", "BC", "CA", "A", "B", "C"] },
  isosceles: { corners: "ABC", given: ["AB", "BC", "CA", "A", "B", "C"] },
  equilateral: { corners: "ABC", given: ["AB", "BC", "CA"] },
  square: { corners: "ABCD", given: ["AB", "BC", "CD", "DA"] },
  rectangle: { corners: "ABCD", given: ["AB", "BC", "CD", "DA"] },
  parallelogram: { corners: "ABCD", given: ["AB", "BC", "CD", "DA", "A", "B", "C", "D"] },
  circle: { corners: "O", given: ["r"] },
  points: { corners: "", given: [] },
}
export const POINT_WAYS: readonly string[] = ["mid", "foot", "bisect", "share", "cross", "around", "inside", "round", "xy"]
export const GEOMETRY_PARTS: readonly string[] = ["line", "angle", "equal", "circle", "area", "point"]
export const POINTS_MAX = 8

/** What each type of diagram holds (#3995): boxes, links, and the words for a relation. As in Lumen's diagram-data.mjs. */
export const DIAGRAMS = {
  class: { items: [1, 8], links: 12, hows: ["is", "is a", "extends", "inherits", "implements", "owns", "composition", "has", "aggregation", "uses", "depends", "depends on"] },
  sequence: { items: [2, 6], links: 12, hows: ["call", "calls", "reply", "replies", "returns", "return"] },
  mind: { items: [2, 24], links: 0, hows: [] },
} as const
/** Lines in one box of a class diagram. */
export const DIAGRAM_MEMBERS_MAX = 6
/** Branches of a mind map one behind the other, from its centre. */
export const MIND_DEEP = 4
/** What can happen to a diagram while they talk about it, and how often in one message. As in Lumen's change.mjs. */
export const CHANGE_WAYS = ["open", "close", "add", "links", "remove", "set", "zoom", "select"] as const
export const CHANGES_MAX = 8

export type DrawKind = keyof typeof DRAW_KINDS
export interface DrawItem { t?: string; at?: string; [key: string]: unknown }
/** The agent points at parts of a drawing, or circles them, by their names (#3993). */
export interface DrawMark { point?: string | string[]; circle?: string | string[]; x?: number; at: string }
/** One of CHANGE_WAYS with what it is about, and the spoken word it comes with (#3995). */
export type DrawChange = { at: string; [key: string]: unknown }
/** `same`: no new drawing, only marks on the one that is there, or changes of it. */
export interface Drawing { kind: DrawKind | "same"; items: DrawItem[]; marks?: DrawMark[]; change?: DrawChange[]; source?: string; example?: true; [key: string]: unknown }

/** Drawings in one answer, and the size of all of them together. */
export const DRAWINGS_MAX = 6
export const DRAW_CHARS_MAX = 24_000
/** Marks on one drawing, and parts in one mark: as in Lumen's parts.mjs. */
export const MARKS_MAX = 8
export const MARK_PARTS_MAX = 6
/** Lines of code in one drawing, and letters in one line: more cannot be read on a small window. */
export const CODE_LINES_MAX = 10
export const CODE_LINE_MAX = 44
/** Letters of TeX in one line of a calculation. */
export const MATH_CHARS_MAX = 160

/** When to show something. The same question on every surface. */
export const VISUAL_RULE =
  "For every answer, short or long, ask yourself: would a visual help them understand this? Judge by what the answer is about, " +
  "not by its length. When you explain something, start with one concrete example from daily life, and show the visual that fits. " +
  "When a visual adds nothing (a yes, a time, a name, a confirmation, small talk), use words only."

/** Numbers are never made up in silence. */
export const FIGURES_RULE =
  "Every figure needs a source you really have, or it is marked as an example. Never present a made-up figure as real."

const SPOKEN_GUIDE = [
  "Which visual fits:",
  "- amounts to compare: bars; one or a few key figures: number",
  "- how one thing changes with another, a trend, or a function that is studied (its roots, highest point, slope, area): curve",
  "- a process: steps or flow; something that repeats: ring; parts of a whole: tree",
  "- two options, before and after, a small table: versus; what is done or true and what is not: check",
  "- how a function runs (where it goes up and down, its values at the turns): vary",
  "- dates and order in time: time",
  "- a shape, a place or a simple map, a scene, a comparison from daily life, a thing that moves, notes on a drawing: sketch",
  "- code, a query or a command, explained line by line: code",
  "- why something rolls, speeds up, falls or flies in a bow (slope, gravity, energy): live, which they play with: they draw a guess, then see what happens",
  "- a formula or a calculation worked step by step: math",
  "- an issue, or a pull or merge request, on GitHub or GitLab that you speak about, or what is being worked on now in a project there: card",
  "- classes, tables or things with their properties and how they relate: diagram, type class; who sends what to whom, in order (a login, a payment, a call between services): diagram, type sequence",
  "- a topic with its parts and what belongs to each, ideas, a plan seen as a whole: diagram, type mind",
  "- a sphere, cylinder, cone, cube or pyramid: its measures, its area or volume, what is inside: solid, which turns and can be cut open",
  "- a triangle, a four-sided figure, a circle, angles, parallel lines, a proof or a task from plane geometry: geometry",
  "A longer explanation should mix several: for example a sketch of the daily-life comparison, then a curve, then steps.",
]

const SPOKEN_FORMAT = [
  "Start speaking at once: write the first spoken sentence straight away, and work out the drawing only when you get to the block. The listener never waits for a drawing.",
  "How: say the whole answer first in plain words, as if there were no drawing, and never mention the block. Then end the message with ONE block, the last thing you write:",
  "```agentx:ui",
  '{"draw": [{"kind": "bars", "example": true, "items": [{"t": "By bus", "v": 40, "say": "40 min", "at": "bus"}, {"t": "By bike", "v": 25, "say": "25 min", "at": "bike"}]}, {"kind": "ring", "items": [{"t": "Rain", "at": "rain"}, {"t": "River", "at": "river"}, {"t": "Cloud", "at": "cloud", "key": true}]}]}',
  "```",
  'Every drawing has "kind" and "items", the list of its parts. Each part has "t", a label of at most 30 characters in the language of the answer, and "at", the word of your spoken answer it appears with: copied exactly, in the order they are said ("word#2" for the second time it is said). Parts of one drawing belong to words said close together; up to 6 drawings, one after the other. One part may have "key": true.',
  "The items of each kind:",
  "- steps, flow, time: 2 to 5 (time: also \"when\"); ring, tree: 3 to 6, for tree the first part is the whole",
  '- versus: 2 to 8, "side": 0 or 1, both sides used; check: 2 to 6, "ok": true or false',
  '- bars: 2 to 6, "v" the amount, "say" how it is written; number: 1 to 3, "v" the figure, "pre" and "post" up to 6 characters',
  '- curve: on the drawing "x": [from, to], "y": [from, to], "xl" and "yl" axis names; 1 to 8 parts, each with one of these: "f": a formula of x such as "2*x^2" (also sin, cos, exp, log, sqrt, abs, pi), or "p": [x, y], a point. ' +
    'These belong to the curve before them, and Lumen works out the exact place, so never work it out for the drawing: "mark": "root", "highest", "lowest" or "meet" (where the last two curves cross); "tangent": x; "area": [from, to] down to the x axis, or with "between": true to the curve before; "asymptote": "x = 2" or "y = x + 1". ' +
    'A "t" that ends in "=" gets the value behind it ("Slope =", "Area ="), and a mark without "t" shows its value. Grid, numbers and colours come by themselves; best at most 3 curves. ' +
    'Example: {"kind": "curve", "example": true, "x": [-1, 5], "y": [-2, 5], "xl": "Seconds", "yl": "Metres", "items": [{"f": "4*x - x^2", "t": "Height", "at": "ball"}, {"mark": "highest", "t": "Top", "at": "top"}, {"mark": "root", "at": "lands"}, {"tangent": 1, "t": "Slope =", "at": "speed"}]}. ' +
    "A value you say must be right: it stands on the drawing",
  '- vary: 1 to 3 parts; on the drawing "f": a formula of x as in curve, and "x": [from, to]. Each part shows one row, "row": "x" (the places where it turns, and both ends), "slope" (+ or − between them) or "f" (its value at each place, with an arrow up or down), each at most once. ' +
    'Lumen works out every place and value, so never write one. Example: {"kind": "vary", "example": true, "f": "x^3 - 3*x", "x": [-3, 3], "items": [{"row": "x", "at": "places"}, {"row": "slope", "at": "goes"}, {"row": "f", "at": "value"}]}. ' +
    "A formula with a gap, or with more than 4 turns, is not shown",
  '- sketch: 2 to 16, on a field 100 wide and 44 high, y down; "s": "path" or "arrow" with "d": [[x, y], ...] (also "smooth", "close", "fill", "dash"), "circle" with "c": [x, y] and "r", "label" with "c" and "t". Only a "label" shows its text: name the shapes that need it with one, beside them',
  `- code: on the drawing "lang" and "code": ["line", ...], best 3 to 6 lines, at most ${CODE_LINES_MAX} of ${CODE_LINE_MAX} letters, indented with spaces. It is all there from the start; each of the 1 to 10 parts moves the highlight and has no "t" but "line": 1 for the first, and if useful "part": a piece of that line copied exactly, "note": a few words beside it, "val": a value after this step such as "total = 5", "out": what it prints, "to": the new text of the whole line when it changes. ` +
    'Example: {"kind": "code", "lang": "python", "code": ["total = 0", "for p in [2, 3]:", "    total += p"], "items": [{"line": 1, "at": "zero", "val": "total = 0"}, {"line": 3, "part": "+= p", "at": "adds", "note": "once for each price", "val": "total = 2"}]}. ' +
    "The code is only shown, never run: work out every value yourself. Say what a line does, never read its symbols aloud",
  '- live: 1 to 4, on the drawing "model": "hill" (a ball rolls down a hill and off an edge; the only model), "set": {"height": 0.4 to 2.2, in metres} and "ask", the question they answer by drawing, at most 60 characters; each part has "part": "hill", "ball", "edge" or "ground". Always "example": true. It stays on the screen, so send it once, as the last drawing, and end by asking them to guess',
  `- math: 1 to 8 parts, each one line of a calculation under the one before, at most 6 different lines. No "t" but "tex": the whole line in TeX, at most ${MATH_CHARS_MAX} letters, with every backslash written twice, and if useful "note": a few words beside it. Put \\\\hl{...} around what changes or what you speak about. A part with the same line and another \\\\hl only moves the highlight. ` +
    'Example: {"kind": "math", "items": [{"tex": "\\\\hl{2x} + 3 = 11", "at": "twice"}, {"tex": "2x = 11 \\\\hl{- 3}", "at": "subtract", "note": "both sides"}, {"tex": "x = \\\\hl{\\\\frac{8}{2}} = 4", "at": "divide"}]}. ' +
    "Fractions, roots, powers, sums and matrices work; words belong in the note, not in the TeX. Work out every line yourself, and say the math in words",
  '- card: 1 to 4 parts; on the drawing "ref": the full web address of one issue, of one pull or merge request, or of a project (what is being worked on there now, apart from what waits), and "lang": "en", "fr" or "ar", the language of the answer. AgentX reads it and fills the card in itself, so never write its title, state or figures. Each part has no "t" but "row": "title", "owner", "progress" (its checklist) or "last" (the last move); for an issue that is a test case "title", "steps", "tester" (who tested it) or "proves" (the issue it proves), and its result always shows; for a pull or merge request "title", "changes" (files and lines), "checks" or "blocks" (what holds the merge back); for a project "title" (how many), "work" (the three that moved last) or "waits" (blocked, on hold, in review); each at most once: the row your words speak about. ' +
    'Example: {"kind": "card", "ref": "https://github.com/acme/shop/issues/12", "lang": "en", "items": [{"row": "title", "at": "issue"}, {"row": "progress", "at": "three"}]}. ' +
    "When they then ask to open it, open its address. To comment, assign, close, review or merge, first say exactly what you will write or change, and do it only after their yes; before a merge, also say what blocks it and which checks failed",
  `- diagram: "type": "class", "sequence" or "mind", the boxes in "items" and the lines between them in "links", at most 12. Each box has a short "id" and "t"; each link "from" and "to" (ids of boxes), "how", "t" and its own "at". Lumen places everything, so never give a place. ` +
    `Class: 1 to 8 boxes, each with "has" (its properties) and "does" (its methods), together at most ${DIAGRAM_MEMBERS_MAX} short lines; "how" is "is a", "implements", "owns" (the part cannot live without it), "has" or "uses", read from "from" to "to"; "t" may be how many ("1..*") or a word. ` +
    'Example: {"kind": "diagram", "type": "class", "items": [{"id": "order", "t": "Order", "has": ["total: number"], "does": ["pay()"], "at": "order"}, {"id": "line", "t": "OrderLine", "has": ["quantity: number"], "at": "lines"}], "links": [{"from": "order", "to": "line", "how": "owns", "t": "1..*", "at": "contains"}]}. ' +
    'Sequence: 2 to 6 who take part, and the messages in order, each with "t", what is sent; "how" is "call" or "reply". ' +
    'Example: {"kind": "diagram", "type": "sequence", "items": [{"id": "b", "t": "Browser", "at": "browser"}, {"id": "s", "t": "Server", "at": "server"}], "links": [{"from": "b", "to": "s", "t": "POST /login", "at": "sends"}, {"from": "s", "to": "b", "how": "reply", "t": "200 OK, token", "at": "returns"}]}. ' +
    `Mind: 2 to 24 parts with short names and no links; the first is the topic in the middle, every other one has "in", the "id" of what it belongs to, at most ${MIND_DEEP} levels below the topic. "closed": true shows a part with only the number of what is inside. ` +
    'Example: {"kind": "diagram", "type": "mind", "items": [{"id": "move", "t": "The move", "at": "move"}, {"id": "flat", "t": "The flat", "in": "move", "at": "flat"}, {"t": "Contract", "in": "flat", "at": "contract"}, {"id": "money", "t": "The money", "in": "move", "at": "money", "closed": true}, {"t": "Rent", "in": "money"}]}. ' +
    "Show only what the answer is about, not a whole system, and say what a line means, not its sign",
  '- solid: 1 to 6 parts; on the drawing "shape": "sphere", "cylinder", "cone", "cube" or "pyramid" (with a square base), and its sizes as numbers when the answer has them: "r" for a sphere, "r" and "h" for a cylinder or cone, "a" (the edge) for a cube, "a" and "h" for a pyramid, and "unit" such as "cm"; without sizes leave them all out. Each part has "t" and "part", each at most once: "shape", "volume", or "cut", which opens the solid down the middle at its word; ' +
    'for a sphere also "radius", "surface"; cylinder "radius", "height", "side", "base"; cone the same and "slant"; cube "edge", "face"; pyramid "edge", "height", "slant", "side" (one of its four triangles), "base". "around": "cylinder" puts the cylinder that just fits around a sphere, with the parts "around", "height", "side" and "band" (the same slice on both, with the same area). ' +
    'Lumen writes the sizes behind their names, and with "value": true on a part also what follows from them (an area, a volume, the slant), so never write a number in "t"; a formula such as "4πr²" is fine. It turns by itself, and they can turn it by hand. ' +
    'Example: {"kind": "solid", "shape": "sphere", "r": 3, "unit": "cm", "around": "cylinder", "example": true, "items": [{"part": "radius", "t": "Radius", "at": "radius"}, {"part": "around", "t": "Cylinder", "at": "cylinder"}, {"part": "surface", "t": "Sphere", "value": true, "at": "skin"}, {"part": "side", "t": "Side", "value": true, "at": "same"}]}. ' +
    "Say what it means, not only the formula",
  '- geometry: 1 to 8 parts; for a figure in the plane, which Lumen works out and draws exactly, so never say where a point is on the screen. On the drawing "shape": "triangle", "isosceles" (CA = CB), "equilateral", "square", "rectangle", "parallelogram", "circle" or "points" (no figure, only your own points), and "given": the sizes the answer has, a side by its two letters and an angle in degrees by its corner, such as {"AB": 4, "BC": 3, "B": 90}, or {"r": 5} for a circle, with "unit" when there is one. Give just enough to fix it (three sizes of a triangle, two sides of a rectangle), or leave it out for a figure in general. Corners are A, B, C (D), the centre of a circle O; "names": "PQR" gives other letters. ' +
    `"points": at most ${POINTS_MAX} further points, each a "name" of one letter and one way to find it: "mid": "AB"; "foot": "C" with "on": "AB" (the foot of a height); "bisect": "A" with "on": "BC" (where the line that halves the angle arrives); "share": 0.3 with "on": "AB"; "cross": ["AM", "BN"]; "around": "ABC" or "inside": "ABC" (the centre of the circle around or in a triangle); "round": 60 (on the circle, in degrees); "xy": [2, 1] only with "points". ` +
    'Each part has "t" and exactly one of: "line": "AB" ("long": true goes on past both ends, "dash": true); "angle": "ABC", or "B" at a corner, with a square when it is 90°; "equal": ["AB", "AC"] or two to four angles, which get the same marks; "circle": "O", around a further point with "through": "A" or "touch": "AB"; "area": "ABC" or "O"; "point": "M". ' +
    'Lumen writes the given sizes, and with "value": true on a part also what follows (a length, an angle, an area), so never write a number in "t". ' +
    'Example: {"kind": "geometry", "shape": "triangle", "given": {"AB": 4, "BC": 3, "B": 90}, "unit": "cm", "example": true, "points": [{"name": "H", "foot": "B", "on": "AC"}], "items": [{"angle": "B", "t": "Right angle", "at": "right"}, {"line": "AC", "t": "Long side", "value": true, "key": true, "at": "long"}, {"line": "BH", "t": "Height", "value": true, "dash": true, "at": "height"}]}',
  `Pointing: on any drawing except live, "marks" points at parts of it, or circles them, while you speak about them: a list of at most ${MARKS_MAX}, each with "point" or "circle" and the name of the part as it stands on the drawing (in code and math the number of the line, on a card the row, in a list of work the number with its sign, as #12), or a list of names to circle together, and "at", the word it comes with. On a curve, "x" gives the place. ` +
    'To point at the drawing that is already on their screen, also when they ask about a part they touched or circled, do not send it again: send {"kind": "same", "marks": [...]}. ' +
    'Example: {"kind": "same", "marks": [{"circle": ["By bus", "By bike"], "at": "both"}, {"point": "By bike", "at": "fastest"}]}. Best one to three marks, only where it helps to see which part you mean',
  `Changing a diagram: one that is on their screen changes while you speak, so do not send it again. "change" is a list of at most ${CHANGES_MAX}, each with "at" and one of these: "open" or "close": a part, to show or hide what is inside; "add": a new box, if useful with "links" to it; "links" alone; "remove": a part, or {"from", "to"} for a link; "set": a part, with its new "t", "has", "does" or "key"; "zoom": a part to look at closely, or "all"; "select": a part or a list, to light it. Name a part by its "id" or as it stands on the diagram. ` +
    'Example: {"kind": "same", "change": [{"open": "The money", "at": "money"}, {"add": {"t": "Deposit", "in": "money"}, "at": "deposit"}, {"select": "Deposit", "at": "deposit#2"}]}. ' +
    "The same list on a new diagram builds it up while you explain it. Say in words what changes",
  'A drawing with figures (every bars, number and curve, and any other with a number in a label) needs "source": "where they come from" (at most 60 characters) or "example": true. Without either it is not shown. Write figures in labels as digits, never in words.',
]

/** Added to a spoken turn whose asker can see drawings. */
export const SPOKEN_VISUAL_PROMPT = ["[Show it while you say it]", VISUAL_RULE, ...SPOKEN_GUIDE, FIGURES_RULE, ...SPOKEN_FORMAT].join("\n")

/** Added to a written Hub chat turn, after the list of its parts. */
export const HUB_VISUAL_PROMPT = [
  "[Explanations on the Hub]",
  VISUAL_RULE,
  "An explanation may use the same ```openui blocks, beside your text: amounts or a trend as a Chart, key figures as MetricsRow, options or before and after as a Table or cards, dates as a Table in order. " +
    "A process or the parts of a whole stays a short numbered or bulleted list.",
  FIGURES_RULE,
].join("\n")

/** One setting for all agents (`visualAnswers`), one per agent, and an agent without rich replies has none. */
export function visualsOn(all: boolean | undefined, agent?: { visualAnswers?: boolean; richMessages?: boolean }): boolean {
  if (agent?.richMessages === false) return false
  return agent?.visualAnswers ?? all ?? true
}

// --- The check ---

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "")
/** Names of substances hold digits that are no figures: H2O, CO₂. */
const FORMULA = /(?<![\p{L}\p{N}])(?:(?:H|C|N|O|S|P|K|Na|Cl|Ca|Fe|Mg|Si|Al)[\d₀-₉]{0,2}){2,}(?![\p{L}\p{N}])/gu
/** Any other digit is a figure, also one after a letter: USD40, x2. */
const figureIn = (s: string): boolean => /\p{N}/u.test(s.replace(FORMULA, "").replace(NUMBERED, "").replace(NAMED, ""))
/** A year alone is a date, not an amount. */
const withoutYears = (s: string): string => s.replace(/(?<![\p{L}\p{N}.,])[12]\d{3}(?![\p{L}\p{N}%٪]|[.,]\d)/gu, "")
/** A number that only counts: "Step 1". */
const NUMBERED = /(?<!\p{L})(?:step|stage|phase|part|étape|partie|الخطوة|المرحلة)\s\p{N}{1,2}(?![\p{L}\p{N}%٪.,])/giu
/** A number that is part of a name in capitals: COVID-19. Not "Sales-40", so this one minds the case. */
const NAMED = /(?<![\p{L}\p{N}])\p{Lu}{4,}-\p{N}{1,2}(?![\p{L}\p{N}%٪.,])/gu
/** An amount where a date belongs: 40%, 40 percent, $5, 400k, 3 million, 30 people, 40 km, 12,000. */
const AMOUNT = /[%٪‰\p{Sc}]|\p{N}[,.]\p{N}{3}(?!\p{N})|\p{N}\s?(?:k|m|bn|x|km|kg|percent|per cent|pour cent|people|persons?|personnes?|users?|thousand|millions?|billions?|milliards?|مليون|مليار|ألف)(?!\p{L})|(?:USD|EUR|GBP|TND)/iu

/** Lines as they will be shown. Half a line would teach something wrong, so what does not fit is refused, not cut. */
function codeText(v: unknown): string {
  const t = String(v).trimEnd()
  if (t.length > CODE_LINE_MAX) throw new Error(`code: a line longer than ${CODE_LINE_MAX} letters`)
  if (/\p{Cc}/u.test(t)) throw new Error("code: a tab or another control character in a line")
  return t
}

const GRAPH_PARTS = ["f", "p", "mark", "area", "tangent", "asymptote"] as const
const GRAPH_MARKS = ["root", "highest", "lowest", "meet"]
const isFigure = (v: unknown): boolean => v != null && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v))
const arePair = (v: unknown): v is [unknown, unknown] => Array.isArray(v) && v.length === 2 && v.every(isFigure)

/** What each part of a graph is made of. The formulas themselves are read by Lumen (graph-data.mjs), which refuses what it cannot draw. */
function checkCurve(items: DrawItem[]): void {
  let curves = 0
  for (const i of items) {
    const named = GRAPH_PARTS.filter((k) => i[k] != null && i[k] !== "")
    if (named.length !== 1) throw new Error(`curve: a part is one of ${GRAPH_PARTS.join(", ")}`)
    const kind = named[0]
    if (kind === "f") curves++
    if (kind === "p" && !(Array.isArray(i.p) && arePair(i.p.slice(0, 2)))) throw new Error("curve: a point without its two numbers")
    if (kind === "asymptote" && !/^\s*[xy]\s*=\s*\S/.test(String(i.asymptote))) throw new Error('curve: an asymptote is "x = 2" or "y = x + 1"')
    if (kind === "mark" && !GRAPH_MARKS.includes(String(i.mark))) throw new Error(`curve: no such mark: ${String(i.mark).slice(0, 20)}`)
    if (kind === "tangent" && !isFigure(i.tangent)) throw new Error("curve: a tangent without its x")
    if (kind === "area" && !(arePair(i.area) && Number(i.area[0]) < Number(i.area[1]))) throw new Error("curve: an area goes from one x to a larger one")
    const needs = kind === "f" || kind === "p" || kind === "asymptote" ? 0 : i.mark === "meet" || (kind === "area" && i.between) ? 2 : 1
    if (curves < needs) throw new Error(`curve: ${kind} before its curve`)
  }
}

/** The rows of each card, by what it is a card of. */
export const CARD_ROWS = {
  issue: ["title", "owner", "progress", "last"],
  test: ["title", "steps", "tester", "proves"],
  change: ["title", "changes", "checks", "blocks"],
  list: ["title", "work", "waits"],
}

/** A card names its issue, its pull or merge request, or its project, and the rows that are spoken about. What stands on it is read by AgentX (src/voice/forge-card.ts), never written by the agent. */
function checkCard(raw: Record<string, unknown>, items: DrawItem[]): void {
  if (!/^https?:\/\/\S+$/.test(textOf(raw.ref))) throw new Error("card: no web address")
  if (raw.card != null) throw new Error("card: AgentX fills it in, not the agent")
  const one = /\/(pull|merge_requests|issues)\/\d+/.exec(textOf(raw.ref))?.[1]
  const known = !one ? CARD_ROWS.list : one !== "issues" ? CARD_ROWS.change : [...new Set([...CARD_ROWS.issue, ...CARD_ROWS.test])]
  const rows = items.map((i) => String(i.row))
  if (!rows.every((r) => known.includes(r)) || new Set(rows).size !== rows.length) throw new Error(`card: each part is a different one of ${known.join(", ")}`)
}

const VARY_ROWS = ["x", "slope", "f"]

/** A variation table: one formula and its range, and the rows to show. Lumen works out the places and values (vary-data.mjs) and refuses a formula it cannot. */
function checkVary(raw: Record<string, unknown>, items: DrawItem[]): void {
  if (typeof raw.f !== "string" || !raw.f.trim()) throw new Error("vary: no formula")
  if (!(Array.isArray(raw.x) && arePair(raw.x) && Number(raw.x[0]) < Number(raw.x[1]))) throw new Error('vary: "x" goes from one number to a larger one')
  const rows = items.map((i) => String(i.row))
  if (!rows.every((r) => VARY_ROWS.includes(r)) || new Set(rows).size !== rows.length) throw new Error(`vary: each part is a different one of ${VARY_ROWS.join(", ")}`)
}

/** The same check as in Lumen's drawing.mjs; test/visual-answers.test.ts keeps both in step. */
function checkCode(raw: Record<string, unknown>, items: DrawItem[]): void {
  const lines = typeof raw.code === "string" ? raw.code.trimEnd().split("\n") : raw.code
  if (!Array.isArray(lines) || !lines.every((l) => typeof l === "string") || !lines.some((l) => l.trim())) throw new Error("code: no lines of code")
  if (lines.length > CODE_LINES_MAX) throw new Error(`code: ${lines.length} lines, more than ${CODE_LINES_MAX}`)
  const now = lines.map(codeText)
  for (const i of items) {
    const line = Number(i.line)
    if (!Number.isInteger(line) || line < 1 || line > now.length) throw new Error("code: a part without a line that is there")
    if (i.to != null) now[line - 1] = codeText(i.to)
    if (i.part != null && !now[line - 1].includes(String(i.part))) throw new Error("code: a part that is not in its line")
    if (i.val != null) codeText(i.val)
    if (i.out != null) String(i.out).trimEnd().split("\n").forEach(codeText)
  }
}

/** What JSON makes of a backslash an agent wrote once: \frac begins with a form feed, \times with a tab. */
const LOST = { "\f": "\\f", "\t": "\\t", "\b": "\\b", "\r": "\\r" } as const

/** TeX with its backslashes back. Lumen sets it and leaves out what it cannot set; here only what is broken for sure is refused. */
function checkTex(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("math: a part without its tex")
  let t = v.replace(/[\f\t\b\r](?=[a-zA-Z])/g, (c) => LOST[c as keyof typeof LOST]).replace(/\n(?=(?:eq|e|u|abla|ot|otin|eg)(?![a-zA-Z]))/g, "\\n")
  // a new row of a matrix, written with one backslash
  if (/\\begin\{/.test(t)) t = t.replace(/(?<!\\)\\(?=[\s\d-]|$)/g, "\\\\")
  t = t.replace(/\s+/g, " ").trim()
  if (t.length > MATH_CHARS_MAX) throw new Error(`math: a line longer than ${MATH_CHARS_MAX} letters`)
  if (/\p{Cc}/u.test(t)) throw new Error("math: a control character")
  let deep = 0
  for (const [c] of t.matchAll(/\\.|[{}]/g)) {
    if (c === "{") deep++
    else if (c === "}" && --deep < 0) break
  }
  if (deep) throw new Error("math: braces that do not match")
  return t
}

/** A link of a diagram joins two boxes that are there, in a way that can be drawn. */
function checkLink(link: unknown, type: keyof typeof DIAGRAMS, ids: string[]): void {
  if (!isObject(link) || !ids.includes(textOf(link.from)) || !ids.includes(textOf(link.to))) throw new Error("diagram: a link to a box that is not there")
  const how = link.how == null ? null : String(link.how).trim().toLowerCase()
  if (how !== null && !(DIAGRAMS[type].hows as readonly string[]).includes(how)) throw new Error(`diagram: no such relation: ${how.slice(0, 20)}`)
  if (type === "sequence" && !textOf(link.t)) throw new Error("diagram: a message without words")
}

/** The same rules as in Lumen's diagram-data.mjs; test/visual-answers.test.ts keeps both in step. Refused whole: a diagram with a line missing teaches something false. */
function checkDiagram(raw: Record<string, unknown>, items: DrawItem[]): void {
  if (typeof raw.type !== "string" || !Object.hasOwn(DIAGRAMS, raw.type)) throw new Error(`diagram: no such type: ${String(raw.type).slice(0, 20)}`)
  const type = raw.type as keyof typeof DIAGRAMS
  const { items: [least, most], links: linksMax } = DIAGRAMS[type]
  if (items.length < least || items.length > most) throw new Error(`diagram: ${items.length} boxes, not ${least} to ${most}`)
  const links = raw.links ?? []
  if (!Array.isArray(links) || links.length > linksMax) throw new Error(`diagram: "links" is a list of at most ${linksMax}`)
  if (type === "sequence" && !links.length) throw new Error("diagram: a sequence without messages")
  const ids = items.map((i) => textOf(i.id ?? i.t))
  if (new Set(ids).size < ids.length) throw new Error("diagram: two boxes with the same id")
  const members = (i: DrawItem) => [i.has ?? [], i.does ?? []].flat().filter(textOf).length
  if (type === "class" && items.some((i) => members(i) > DIAGRAM_MEMBERS_MAX)) throw new Error(`diagram: a box with more than ${DIAGRAM_MEMBERS_MAX} lines`)
  for (const l of links) checkLink(l, type, ids)
  if (type === "mind") checkMind(items, ids)
}

/** Every part of a mind map hangs on one that is there, and comes back to the centre. */
function checkMind(items: DrawItem[], ids: string[]): void {
  if (items[0].in != null) throw new Error('diagram: the first part of a mind map is its centre, without "in"')
  const up = items.map((i, n) => (n === 0 ? -1 : i.in == null ? 0 : ids.indexOf(textOf(i.in))))
  if (up.slice(1).includes(-1)) throw new Error('diagram: "in" names a part that is not there')
  for (let n = 1; n < items.length; n++) {
    let deep = 0
    for (let k = n; k > 0 && deep <= MIND_DEEP; k = up[k]) deep++
    if (deep > MIND_DEEP) throw new Error(`diagram: a part more than ${MIND_DEEP} levels below the centre, or one in itself`)
  }
}

const isName = (v: unknown): boolean => !!textOf(v)
/** What is wrong with a change as it is written, or null. Whether its part is there only Lumen knows: it leaves out a change that cannot be made. */
function changeFault(c: unknown): string | null {
  if (!isObject(c)) return "not a change"
  const ways = CHANGE_WAYS.filter((w) => c[w] != null && !(w === "links" && c.add != null))
  if (ways.length !== 1) return `one of ${CHANGE_WAYS.join(", ")}`
  if (!textOf(c.at)) return "no spoken word"
  const [way] = ways, v = c[way]
  const good = way === "add" ? isObject(v) && isName(v.t)
    : way === "links" ? Array.isArray(v) && v.length > 0
    : way === "select" ? [v].flat().length > 0 && [v].flat().every(isName)
    : isName(v) || (way === "remove" && isObject(v) && isName(v.from) && isName(v.to))
  if (!good) return `"${way}" names no part`
  const links = c.links ?? []
  return Array.isArray(links) && links.every((l) => isObject(l) && isName(l.from) && isName(l.to)) ? null : "a link without its two ends"
}

/** The changes that can be made; `left` hears about the others. The diagram and the words stay. */
function readChanges(raw: unknown, left: string[]): DrawChange[] {
  if (raw == null) return []
  const list = Array.isArray(raw) ? raw : [raw]
  if (list.length > CHANGES_MAX) left.push(`change: ${list.length - CHANGES_MAX} more than ${CHANGES_MAX}`)
  return list.slice(0, CHANGES_MAX).filter((c, n): c is DrawChange => {
    const fault = changeFault(c)
    if (fault) left.push(`change ${n + 1}: ${fault}`)
    return !fault
  })
}

/** The figures a change brings onto the drawing. */
const changeFigures = (type: unknown, list: DrawChange[]): boolean =>
  list.some((c) => diagramFigures({ type, links: c.links }, [...(isObject(c.add) ? [c.add] : []), ...(c.set != null ? [{ t: textOf(c.t) }] : [])]))

/** Digits in a diagram that are no figures: how many a link joins (1..*), the answer of a server (200 OK, HTTP 404), a path (/v1/pay) and the name of a call (sha256). */
const COUNTS = /(?<![\p{L}\p{N}.,])\d+\s?\.\.\s?(?:\d+|\*|n(?!\p{L}))/gu
const STATUS = /\bHTTP\s?[1-5]\d\d\b|\b[1-5]\d\d(?=\s(?:OK|Created|Accepted|No Content|Moved|Found|Not Modified|Bad Request|Unauthorized|Forbidden|Not Found|Conflict|Gone|Unprocessable|Too Many|Internal|Bad Gateway|Service Unavailable|Gateway Timeout)\b)/gi
const CODE_NAME = /(?<!\S)\/[^\s?]+|[\p{L}_][\p{L}\p{N}_.]*(?=\()/gu
const inDiagram = (t: unknown): boolean => figureIn(textOf(t).replace(COUNTS, "").replace(STATUS, "").replace(CODE_NAME, ""))

function diagramFigures(raw: Record<string, unknown>, items: DrawItem[]): boolean {
  const words = (Array.isArray(raw.links) ? raw.links : []).map((l) => textOf(l.t))
  // "1" alone on a line between classes counts what it joins
  return items.some((i) => inDiagram(i.t)) || words.some((t) => !(raw.type === "class" && /^\d{1,2}$/.test(t)) && inDiagram(t))
}

const MEASURED = /\d\s*(?:$|%|(?:mm|cm|dm|m|km|ml|l)(?![a-z]))/i
const isSized = (raw: Record<string, unknown>): boolean => ["r", "h", "a"].some((k) => raw[k] != null)

/** A solid Lumen can make: all its sizes or none, and parts it really has, each once. */
function checkSolid(raw: Record<string, unknown>, items: DrawItem[]): void {
  const made = typeof raw.shape === "string" && Object.hasOwn(SOLIDS, raw.shape) ? SOLIDS[raw.shape] : null
  if (!made) throw new Error(`solid: no such shape: ${String(raw.shape).slice(0, 20)}`)
  const given = made.sizes.filter((k) => raw[k] != null)
  if (given.length && given.length < made.sizes.length) throw new Error(`solid: a ${raw.shape} needs ${made.sizes.join(" and ")}, or no size`)
  if (given.some((k) => !(Number(raw[k]) > 0 && Number(raw[k]) <= 1e6))) throw new Error("solid: a size is not a number above 0")
  const high = Number(raw.h) / (raw.a != null ? Number(raw.a) : 2 * Number(raw.r))
  if (given.length === 2 && (high < 0.15 || high > 6)) throw new Error("solid: too flat or too thin to draw")
  const around = raw.around != null && raw.around !== false
  if (around && (raw.around !== "cylinder" || raw.shape !== "sphere")) throw new Error("solid: only a cylinder, around a sphere")
  const can = around ? [...made.parts, ...SOLID_AROUND] : made.parts
  const named = items.map((i) => textOf(i.part))
  const wrong = named.find((p, n) => !can.includes(p) || named.indexOf(p) !== n)
  if (wrong !== undefined) throw new Error(`solid: no such part, or a second time: ${wrong.slice(0, 20)}`)
}

const lettersOf = (v: unknown): string[] => [...textOf(v)]

/** A figure of plane geometry: known sizes, points that are found in one way, and parts between points that are there. Whether the sizes fit is for Lumen. */
function checkGeometry(raw: Record<string, unknown>, items: DrawItem[]): void {
  const made = typeof raw.shape === "string" && Object.hasOwn(FIGURES, raw.shape) ? FIGURES[raw.shape] : null
  if (!made) throw new Error(`geometry: no such figure: ${String(raw.shape).slice(0, 20)}`)
  const own = lettersOf(raw.names)
  if (own.length && (own.length !== made.corners.length || new Set(own).size !== own.length)) throw new Error("geometry: one letter for each corner")
  const corners = own.length ? own : [...made.corners]
  checkGiven(raw, made, corners)
  const known = new Set(corners)
  const points = raw.points ?? []
  if (!Array.isArray(points) || !points.every(isObject) || points.length > POINTS_MAX) throw new Error(`geometry: "points" is a list of at most ${POINTS_MAX}`)
  for (const p of points) {
    const name = lettersOf(p.name)
    if (name.length !== 1 || known.has(name[0])) throw new Error("geometry: a point needs one letter of its own")
    if (POINT_WAYS.filter((w) => p[w] != null).length !== 1) throw new Error(`geometry: point ${name[0]} needs one way to find it`)
    known.add(name[0])
  }
  for (const i of items) {
    const what = GEOMETRY_PARTS.filter((k) => i[k] != null)
    if (what.length !== 1) throw new Error(`geometry: a part is one of ${GEOMETRY_PARTS.join(", ")}`)
    const unknown = [i[what[0]]].flat().flatMap(lettersOf).find((c) => !known.has(c))
    if (unknown) throw new Error(`geometry: no such point: ${unknown}`)
  }
}

/** The sizes of a figure, by the letters it has. */
function checkGiven(raw: Record<string, unknown>, made: { corners: string; given: readonly string[] }, corners: string[]): void {
  if (raw.given != null && !isObject(raw.given)) throw new Error('geometry: "given" names each size')
  for (const [key, v] of Object.entries(raw.given ?? {})) {
    const plain = key === "r" ? [key] : lettersOf(key).map((c) => made.corners[corners.indexOf(c)] ?? "?")
    if (!made.given.includes(plain.join("")) && !made.given.includes([...plain].reverse().join(""))) throw new Error(`geometry: not a size of this figure: ${key.slice(0, 8)}`)
    if (!(Number(v) > 0 && Number(v) <= 1e6)) throw new Error(`geometry: not a size above 0: ${key.slice(0, 8)}`)
  }
}

/** A right angle is what a figure is, not a figure from somewhere; so are the letters of its points. */
function geometryFigures(raw: Record<string, unknown>, items: DrawItem[]): boolean {
  const sizes = Object.entries(isObject(raw.given) ? raw.given : {})
  const placed = (Array.isArray(raw.points) ? raw.points : []).some((p) => p.xy != null)
  return placed || sizes.some(([k, v]) => k === "r" || lettersOf(k).length > 1 || Number(v) !== 90) || items.some((i) => MEASURED.test(textOf(i.t)) || /\d\s*°/.test(textOf(i.t).replace(/\b(?:90|180|360)\s*°/g, "")))
}

function hasFigures(kind: DrawKind, items: DrawItem[], raw: Record<string, unknown>): boolean {
  if (kind === "diagram") return diagramFigures(raw, items)
  if (kind === "bars" || kind === "number" || kind === "live") return true
  if (kind === "curve" || kind === "vary") return true // a formula makes figures too
  // the numbers of a formula such as 4πr² are not figures
  if (kind === "solid") return isSized(raw) || items.some((i) => MEASURED.test(textOf(i.t)))
  if (kind === "geometry") return geometryFigures(raw, items)
  // Dates are what a time line is made of.
  if (kind === "time") return items.some((i) => figureIn(withoutYears(textOf(i.t))) || AMOUNT.test(textOf(i.when)))
  // Digits in code are code, and those in a calculation follow from it; a note beside it can hold a figure.
  if (kind === "code" || kind === "math") return items.some((i) => figureIn(textOf(i.note ?? i.t)))
  return items.some((i) => figureIn(textOf(i.t)))
}

/** Kinds whose parts may have no label. */
const LABEL_FREE: readonly DrawKind[] = ["sketch", "curve", "code", "math", "vary", "card"]

/** Marks that can be drawn. Lumen finds the parts by name and leaves out a mark that names none; the drawing and the words stay. */
function readMarks(raw: unknown): DrawMark[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isObject).flatMap((m) => {
    const how = textOf(m.circle) || Array.isArray(m.circle) ? "circle" : "point"
    const names = [m[how]].flat().map(textOf).filter(Boolean)
    const at = textOf(m.at)
    if (!at || !names.length || names.length > MARK_PARTS_MAX) return []
    return [{ [how]: names.length === 1 ? names[0] : names, ...(isFigure(m.x) ? { x: Number(m.x) } : {}), at }]
  }).slice(0, MARKS_MAX)
}

/** Where the figures come from, as it stands under a drawing. */
function figuresFrom(raw: Record<string, unknown>): Pick<Drawing, "source" | "example"> {
  const source = textOf(raw.source)
  return raw.example === true ? { example: true } : source ? { source } : {}
}

function readOne(raw: unknown, left: string[]): Drawing {
  if (!isObject(raw)) throw new Error("not a drawing")
  const marks = readMarks(raw.marks)
  const change = raw.kind === "same" || raw.kind === "diagram" ? readChanges(raw.change, left) : []
  const from = figuresFrom(raw)
  const more = { ...(marks.length ? { marks } : {}), ...(change.length ? { change } : {}), ...from }
  const marked = !!(from.example || from.source)
  if (raw.kind === "same") {
    if (!marks.length && !change.length) throw new Error("same: no mark or change with a part and its spoken word")
    // the type is that of the diagram on the screen: a count on a line is taken as one
    if (!marked && changeFigures("class", change)) throw new Error("same: figures without a source and not marked as an example")
    return { kind: "same", items: [], ...more }
  }
  const kind = raw.kind as DrawKind
  if (typeof raw.kind !== "string" || !Object.hasOwn(DRAW_KINDS, raw.kind)) throw new Error(`no such kind: ${String(raw.kind).slice(0, 20)}`)
  const [least, most] = DRAW_KINDS[kind]
  const { items: listed, parts, source: _source, example: _example, marks: _marks, change: _change, ...rest } = raw
  const list = listed ?? parts // agents write either name
  if (!Array.isArray(list) || !list.every(isObject)) throw new Error(`${kind}: no list of parts`)
  if (list.length < least || list.length > most) throw new Error(`${kind}: ${list.length} parts, not ${least} to ${most}`)
  const items = list as DrawItem[]
  if (!items.some((i) => textOf(i.at))) throw new Error(`${kind}: no part names its spoken word`)
  if (!LABEL_FREE.includes(kind) && !items.every((i) => textOf(i.t))) throw new Error(`${kind}: a part without a label`)
  if (kind === "code") checkCode(raw, items)
  if (kind === "curve") checkCurve(items)
  if (kind === "vary") checkVary(raw, items)
  if (kind === "card") checkCard(raw, items)
  if (kind === "diagram") checkDiagram(raw, items)
  if (kind === "solid") checkSolid(raw, items)
  if (kind === "geometry") checkGeometry(raw, items)
  if (kind === "live") {
    const made = typeof raw.model === "string" && Object.hasOwn(LIVE_PARTS, raw.model) ? LIVE_PARTS[raw.model] : null
    if (!made) throw new Error(`live: no such model: ${String(raw.model).slice(0, 20)}`)
    if (!items.every((i) => made.includes(textOf(i.part)))) throw new Error("live: no such part")
  }
  if (kind === "math") for (const i of items) i.tex = checkTex(i.tex)
  if (!marked && (hasFigures(kind, items, raw) || changeFigures(raw.type, change))) throw new Error(`${kind}: figures without a source and not marked as an example`)
  return { ...rest, kind, items, ...more }
}

export interface DrawResult {
  /** The drawings that passed, in order. */
  draw: Drawing[]
  /** Why each of the others was left out, and each change of a diagram that could not be read. */
  refused: string[]
}

/** The `draw` field as an agent wrote it: one drawing or a list. Never throws. */
export function readDraw(raw: unknown): DrawResult {
  const list = Array.isArray(raw) ? raw : [raw]
  const out: DrawResult = { draw: [], refused: [] }
  if (JSON.stringify(raw ?? null).length > DRAW_CHARS_MAX) return { draw: [], refused: ["the drawings are too long"] }
  for (const one of list.slice(0, DRAWINGS_MAX)) {
    try {
      out.draw.push(readOne(one, out.refused))
    } catch (e) {
      out.refused.push(e instanceof Error ? e.message : String(e))
    }
  }
  if (list.length > DRAWINGS_MAX) out.refused.push(`${list.length - DRAWINGS_MAX} more than ${DRAWINGS_MAX} drawings`)
  return out
}
