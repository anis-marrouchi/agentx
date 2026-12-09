# Third-party notices for src/hub/ui

Button, Badge, Card, Tabs, Dialog, Sheet, Tooltip, Skeleton, Switch, Popover,
Select, Command, DropdownMenu, Collapsible and Toaster start from
[shadcn/ui](https://github.com/shadcn-ui/ui) components, copied in and
restyled on the AgentX tokens (`src/daemon/ui/tokens.ts`). Behaviour comes
from [Radix UI Primitives](https://github.com/radix-ui/primitives) (MIT),
used as a package; Command is built on [cmdk](https://github.com/pacocoursey/cmdk)
(MIT) and Toaster on [Sonner](https://github.com/emilkowalski/sonner) (MIT),
also used as packages.

shadcn/ui is under the MIT licence:

> MIT License
>
> Copyright (c) 2023 shadcn
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The scoped reset in `src/hub/styles.css` is Tailwind CSS's preflight
(MIT, Copyright (c) Tailwind Labs, Inc.), with each selector limited to the
Hub's React root so the old Hub pages do not change.

The agent parts in `agent/` (#2755): ToolCall, Reasoning and ApprovalCard
follow the Tool, Reasoning and Confirmation parts of
[shadcn/ui AI Elements](https://github.com/shadcn-ui/ui), restyled on the
same tokens; they are under shadcn/ui's MIT licence above. (AI Elements
moved from Vercel's `vercel/ai-elements`, under Apache-2.0, into shadcn/ui,
under MIT; an earlier line here called the shadcn version Apache-2.0, which
was wrong.) AgentPlan and the state set are AgentX's own. No affectUI Pro
code or visuals are used; Pro items are used as ideas only, under our own
names.

Icons are [Lucide](https://lucide.dev) (`lucide-static`, used as a package),
under the ISC licence: Copyright (c) 2026 Lucide Icons and Contributors.
Some Lucide icons derive from Feather (MIT, Copyright (c) 2013-2023 Cole
Bemis). The full text is in the package's LICENSE file.

The composer's context card (`../shell/ContextCard.tsx`, #2755) marks typed
letters with the text match of [UI SDK](https://github.com/vercel-labs/ui)
(`@ui-sdk/core`, Apache-2.0, Copyright 2026 Vercel, Inc.), used as a package and
not copied. The card's look and code are ours.

Hub parts inside an agent's answer (`../shell/AnswerSpec.tsx`,
`../shell/answer-parts.tsx`, #2755, #3081) are placed from OpenUI Lang by
[OpenUI](https://github.com/thesysdev/openui) (`@openuidev/react-lang`, MIT,
Copyright Thesys Inc.), used as a package and not copied. The parts and their
look are ours, not OpenUI's default look. It is a dev dependency (the Hub
is bundled), so installing AgentX does not run its install-time ping; its
run-time telemetry is off in a browser and opt-in elsewhere.
