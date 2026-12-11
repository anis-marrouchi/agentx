// The silent looping demo at the top of the README: real Hub screens (fictional
// demo data) with a zoom, a pointer that clicks, and a caption per step.
// Unlike the other specs it loops. The screenshots are embedded because GitHub
// shows the file through <img>, which loads nothing from outside it.
import { readFileSync } from "node:fs"
import { C, FONT } from "./kit.mjs"

const W = 920
const SCREEN = 575 // the screenshots are 16:10
const BAR = 56
const H = SCREEN + BAR
const LOOP = 15 // seconds, five for each step
const SHOT = 2880 // width the coordinates below are measured in

const image = name => `data:image/webp;base64,${readFileSync(new URL(`./readme-demo/${name}.webp`, import.meta.url)).toString("base64")}`
const home = image("home")
const task = image("task")

// Where each step's camera ends up (top left corner and zoom) and what it clicks.
const steps = [
  { caption: "Give an agent a job", shot: "home", camera: { x: 728, y: 0, zoom: 1.45 }, click: [2636, 273] },
  { caption: "It works in your tools", shot: "task", camera: { x: 872, y: 100, zoom: 1.7 }, click: [2368, 497] },
  { caption: "You check the result and decide", shot: "home", camera: { x: 750, y: 250, zoom: 1.45 }, click: [2590, 971] },
]

const unit = W / SHOT
const n = v => Number(v.toFixed(1))
const zoomed = ({ x, y, zoom }) => `transform: translate(${n(-x * unit * zoom)}px, ${n(-y * unit * zoom)}px) scale(${zoom})`
const full = "transform: translate(0px, 0px) scale(1)"
// A point of the screenshot, as it appears once the camera has arrived.
const seen = ({ camera, click: [x, y] }) => [n((x - camera.x) * unit * camera.zoom), n((y - camera.y) * unit * camera.zoom)]

const [a, b, c] = steps.map(seen)
const move = ([x, y]) => `transform: translate(${x}px, ${y}px)`
const rest = [W / 2, SCREEN * 0.75]

// Percentages of the loop. Step 1 stays underneath; 2 and 3 fade in over it.
const style = `
text { font-family: ${FONT}; }
.cam, .layer, .pointer, .ring { animation-duration: ${LOOP}s; animation-iteration-count: infinite; animation-timing-function: ease-in-out; }
.cam { transform-origin: 0 0; }
.cam1 { animation-name: cam1; }
.cam2 { animation-name: cam2; }
.cam3 { animation-name: cam3; }
.two, .three { opacity: 0; }
.two { animation-name: two; }
.three { animation-name: three; }
.cap1 { animation-name: one; }
.pointer { ${move(rest)}; animation-name: pointer; }
.ring { opacity: 0; transform-box: fill-box; transform-origin: center; animation-name: ring; }
.ring2 { animation-delay: 5s; }
.ring3 { animation-delay: 10s; }
@keyframes cam1 { 0%, 5% { ${full}; } 15%, 36% { ${zoomed(steps[0].camera)}; } 45%, 100% { ${full}; } }
@keyframes cam2 { 0%, 37% { ${full}; } 47%, 70% { ${zoomed(steps[1].camera)}; } 80%, 100% { ${full}; } }
@keyframes cam3 { 0%, 70% { ${full}; } 80%, 96% { ${zoomed(steps[2].camera)}; } 100% { ${full}; } }
@keyframes one { 0%, 31% { opacity: 1; } 34%, 97% { opacity: 0; } 100% { opacity: 1; } }
@keyframes two { 0%, 31% { opacity: 0; } 34%, 66% { opacity: 1; } 68%, 100% { opacity: 0; } }
@keyframes three { 0%, 64% { opacity: 0; } 67%, 97% { opacity: 1; } 100% { opacity: 0; } }
@keyframes pointer { 0%, 12% { ${move(rest)}; } 23%, 33% { ${move(a)}; } 55%, 66% { ${move(b)}; } 88%, 96% { ${move(c)}; } 100% { ${move(rest)}; } }
@keyframes ring { 0%, 25% { opacity: 0; transform: scale(.4); } 26% { opacity: .9; transform: scale(.6); } 31% { opacity: 0; transform: scale(2); } 100% { opacity: 0; transform: scale(2); } }
@media (prefers-reduced-motion: reduce) { .cam, .layer, .pointer, .ring { animation: none; } .pointer { display: none; } }
`

const screen = (step, i) => `<g class="cam cam${i + 1}"><use href="#${step.shot}"/></g>`
const caption = (step, i) =>
  `<circle cx="32" cy="${SCREEN + BAR / 2}" r="14" fill="${C.accent}"/>` +
  `<text x="32" y="${SCREEN + BAR / 2 + 5}" text-anchor="middle" font-size="14.5" font-weight="700" fill="#fff">${i + 1}</text>` +
  `<text x="58" y="${SCREEN + BAR / 2 + 7}" font-size="20" font-weight="650" fill="${C.ink}">${step.caption}</text>`
// Each caption sits on its own white strip so the one below never shows through.
const strip = `<rect y="${SCREEN}" width="${W}" height="${BAR}" fill="${C.ground}"/>`
const layer = (name, i) => `<g class="layer ${name}">${screen(steps[i], i)}</g>`
const label = (name, i) => `<g class="layer ${name}">${strip}${caption(steps[i], i)}</g>`
const ring = (point, i) => `<circle class="ring ring${i + 1}" cx="${point[0]}" cy="${point[1]}" r="18" fill="none" stroke="${C.accent}" stroke-width="3"/>`

export default `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">AgentX Hub demo</title>
<desc id="d">A silent loop of the AgentX Hub: ${steps.map(s => s.caption.toLowerCase()).join(", ")}.</desc>
<defs>
<image id="home" width="${W}" height="${SCREEN}" href="${home}"/>
<image id="task" width="${W}" height="${SCREEN}" href="${task}"/>
<clipPath id="frame"><rect width="${W}" height="${H}" rx="14"/></clipPath>
<clipPath id="view"><rect width="${W}" height="${SCREEN}"/></clipPath>
</defs>
<style>${style}</style>
<g clip-path="url(#frame)">
<rect width="${W}" height="${H}" fill="${C.ground}"/>
<g clip-path="url(#view)">
${screen(steps[0], 0)}
${layer("two", 1)}
${layer("three", 2)}
${[a, b, c].map(ring).join("\n")}
<g class="pointer"><path d="M0 0 V24 L6.5 18 L11 28 L15.5 26 L11 16.5 H19 Z" fill="${C.ink}" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></g>
</g>
<path d="M0 ${SCREEN} H${W}" stroke="${C.rule}"/>
<g>${strip}${label("cap1", 0)}${label("two", 1)}${label("three", 2)}</g>
</g>
<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="14" fill="none" stroke="#94A3B8" stroke-width="1.5"/>
</svg>
`
