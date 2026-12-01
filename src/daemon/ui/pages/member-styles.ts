// --- Styles of the member pages (/member) (#443) ---
//
// Drawn from the approved concept (branch 443-member-page-concept). Only
// token values. The base rules and the pairing form are the one phone set
// in phone-base.css.ts (Hub review S7), shared with the phone app.
//
// Lists drawn without bullets carry role="list" in the markup: Safari, and
// so VoiceOver, drops list semantics from a list-style: none list.
//
// Icons drawn from CSS (the state marks, the fold chevron) are lucide masks
// (iconMask), so a screen reader reads the words beside them only.

import { AX_BUTTON_CSS, AX_TOOLTIP_CSS } from "../components.css"
import { PHONE_BASE_CSS } from "./phone-base.css"
import { ICONS_CSS, STATES, iconMask, type State } from "../icons"

// The member pages' tones (member-logic.ts, client-logic.ts) drawn with the
// one state set (icons.ts STATES, orca-design recipes §9): same icon and
// colour as the Hub. Free is an agent with nothing to do: Idle.
const TONE_STATE: Record<string, State> = { work: "running", wait: "waiting", stuck: "failed", done: "done", free: "idle", off: "cancelled" }
const TONE_INK: Record<(typeof STATES)[State]["tone"], string> = {
  foreground: "var(--ax-text)", muted: "var(--ax-text-2)", faint: "var(--ax-muted)",
  warning: "var(--ax-amber-ink)", destructive: "var(--ax-red-ink)", success: "var(--tick)",
}
const STATE_MARKS = Object.entries(TONE_STATE).map(([tone, s]) => {
  const mask = iconMask(STATES[s].icon)
  return `.state.${tone} { color: ${TONE_INK[STATES[s].tone]}; }\n.state.${tone}::before { -webkit-mask-image: ${mask}; mask-image: ${mask}; }`
}).join("\n")

export const BASE_CSS = PHONE_BASE_CSS + AX_BUTTON_CSS + `
body { font-size: 16px; line-height: 1.5; }
h1, h2, p, ul, ol { margin: 0; }
ul, ol { padding: 0; list-style: none; }
a { color: var(--link); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
.bar { display: flex; align-items: center; gap: 12px; padding: 14px 20px; background: var(--ax-surface); border-bottom: var(--ax-border-w) solid var(--ax-border); }
.mark { flex: none; width: 36px; height: 36px; border-radius: 10px; }
.bar h1 { font-size: 20px; font-weight: 600; line-height: 1.2; }
.bar .grow { flex: 1; min-width: 0; }
.who { font-size: 14px; color: var(--ax-text-2); overflow-wrap: anywhere; }
.steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; counter-reset: s; }
.steps li { counter-increment: s; font-size: 14px; color: var(--ax-text-2); padding-top: 10px; border-top: 4px solid var(--ax-border-2); }
.steps li::before { content: counter(s) ". "; }
.steps li.done { border-color: var(--ax-blue); }
.steps li.now { border-color: var(--ax-blue); color: var(--ax-text); font-weight: 600; }
.narrow { max-width: 480px; margin: 0 auto; padding: 28px 20px 48px; }
.narrow .steps { margin-bottom: 24px; }
.card { padding: 24px; background: var(--ax-surface); border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-lg); box-shadow: var(--ax-shadow-xs); }
.card h2 { font-size: var(--ax-fs-pane); font-weight: 600; line-height: 1.25; margin-bottom: 8px; }
.card p { color: var(--ax-text-2); }
.help { margin-top: 20px; font-size: 14px; color: var(--ax-text-2); }
.agent .more { justify-self: start; }
@media (pointer: coarse) { .ax-btn--sm { min-height: 44px; } }
`

export const WORK_CSS = ICONS_CSS + AX_TOOLTIP_CSS + `
.icon-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; border: var(--ax-border-w) solid var(--ax-border-2); border-radius: var(--ax-radius-pill); background: var(--ax-surface); color: var(--ax-text); cursor: pointer; }
.strip, .install { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 10px 20px; font-size: 14px; background: var(--ax-amber-t); color: var(--ax-amber-ink); border-bottom: var(--ax-border-w) solid var(--ax-amber-e); }
.strip[hidden], .install[hidden] { display: none; }
.strip button { min-height: 36px; padding: 4px 16px; font: inherit; font-weight: 600; color: var(--ax-amber-ink); background: transparent; border: var(--ax-border-w) solid var(--ax-amber-ink); border-radius: var(--ax-radius-pill); cursor: pointer; }
.strip button:disabled { opacity: 0.55; cursor: default; }
.install { display: block; background: var(--ax-surface-2); color: var(--ax-text-2); border-bottom-color: var(--ax-border); }
.wrap { max-width: 760px; margin: 0 auto; padding: 24px 20px 48px; }
.sum { font-size: 18px; font-weight: 600; line-height: 1.3; margin-bottom: 24px; text-wrap: balance; }
.wrap h2 { font-size: var(--ax-fs-group); font-weight: 600; color: var(--ax-text-2); margin: 32px 0 8px; }
.wrap h2 .n { font-weight: 400; }
.need[hidden] + section h2 { margin-top: 0; }
.need[hidden] { display: none; }
.wrap .need h2 { margin-top: 0; }
.need ul { border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-lg); background: var(--ax-surface); box-shadow: var(--ax-shadow-xs); }
.need li { padding: 14px 20px 18px; }
.need li + li { border-top: var(--ax-border-w) solid var(--ax-border); }
.need .q { font-size: 16px; font-weight: 600; line-height: 1.35; margin: 6px 0 8px; overflow-wrap: anywhere; }
.need .for { color: var(--ax-text-2); overflow-wrap: anywhere; }
.need .for b { color: var(--ax-text); font-weight: 600; }
.state { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; white-space: nowrap; }
.state::before { content: ""; flex: none; width: 16px; height: 16px; background: currentColor; -webkit-mask: center / contain no-repeat; mask: center / contain no-repeat; }
${STATE_MARKS}
.state.work.live::before { animation: ax-ic-spin 1s linear infinite; }
@media (prefers-reduced-motion: reduce) { .state.work.live::before { animation: none; } }
@media (forced-colors: active) { .state::before, .agent .more::before { forced-color-adjust: none; background: ButtonText; } }
.meta { display: flex; flex-wrap: wrap; gap: 2px 18px; font-size: 14px; color: var(--ax-text-2); }
.moved { font-variant-numeric: tabular-nums; }
.note { font-size: 14px; overflow-wrap: anywhere; }
.muted { color: var(--ax-text-2); }
.agents { display: grid; grid-template-columns: 1fr; gap: 12px; }
@media (min-width: 640px) { .agents { grid-template-columns: 1fr 1fr; } }
.agent { display: grid; gap: 6px; align-content: start; padding: 16px 18px 18px; background: var(--ax-surface); border: var(--ax-border-w) solid var(--ax-border-2); border-radius: var(--ax-radius-lg); }
.agent .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; }
.agent .name { font-size: var(--ax-fs-group); font-weight: 600; overflow-wrap: anywhere; }
.agent .what { overflow-wrap: anywhere; }
.agent .hint { font-size: 14px; color: var(--ax-text-2); padding-top: 8px; border-top: var(--ax-border-w) solid var(--ax-border); margin-top: 4px; }
.agent.free { border-color: var(--tick); }
.agent.free .hint { color: var(--ax-text); font-weight: 600; }
.notify { margin-top: 12px; }
.notify[hidden] { display: none; }
.agent .more::before { content: ""; flex: none; width: 16px; height: 16px; background: currentColor; -webkit-mask: ${iconMask("chevron-right")} center / contain no-repeat; mask: ${iconMask("chevron-right")} center / contain no-repeat; transition: transform 150ms ease-out; }
.agent .more[aria-expanded="true"]::before { transform: rotate(90deg); }
.agent .detail { display: none; gap: 14px; padding-top: 14px; border-top: var(--ax-border-w) solid var(--ax-border); }
.agent.open .detail { display: grid; }
.agent.open { border-color: var(--ax-blue); }
@media (min-width: 640px) { .agent.open { grid-column: 1 / -1; } }
.detail .full { overflow-wrap: anywhere; white-space: pre-wrap; }
.detail dl { margin: 0; display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; font-size: 14px; }
.detail dt { color: var(--ax-text-2); }
.detail dd { margin: 0; overflow-wrap: anywhere; }
.rows { border-top: var(--ax-border-w) solid var(--ax-border); }
.row { display: grid; grid-template-columns: 1fr; gap: 4px 20px; padding: 14px 0; border-bottom: var(--ax-border-w) solid var(--ax-border); }
.row .text { overflow-wrap: anywhere; }
@media (min-width: 640px) {
  .row { grid-template-columns: 1fr 230px; }
  .row .side { grid-column: 2; grid-row: 1 / span 3; display: grid; gap: 2px; align-content: start; justify-items: end; text-align: right; font-size: 14px; color: var(--ax-text-2); }
}
@media (max-width: 639px) {
  .row .side { display: flex; flex-wrap: wrap; gap: 2px 18px; align-items: center; font-size: 14px; color: var(--ax-text-2); order: -1; }
}
.blank { padding: 28px 24px; border: var(--ax-border-w) dashed var(--ax-border-2); border-radius: var(--ax-radius-lg); }
.blank p + p { margin-top: 8px; color: var(--ax-text-2); }
.foot { margin-top: 28px; font-size: 14px; color: var(--ax-text-2); }
`

export const WAITING_CSS = `
.pulse { display: inline-block; width: 12px; height: 12px; margin-right: 10px; border-radius: 50%; border: 3px solid var(--ax-amber-ink); box-sizing: border-box; animation: breathe 2.4s ease-in-out infinite; }
@keyframes breathe { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
`
