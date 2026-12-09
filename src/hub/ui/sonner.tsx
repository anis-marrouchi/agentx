// From shadcn/ui (MIT, see NOTICE.md), on Sonner (MIT), restyled on the AgentX tokens.
// Transient confirmations only ("Saved"); anything to read, retry or copy
// stays inline (orca-design P10). Bottom right, lucide icons, the popover
// colours and the one radius. Sonner turns its motion off under
// prefers-reduced-motion itself.
import * as React from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { Icon } from "./icons"
import { LIFT_VAR } from "./toast-lift"

export { toast } from "sonner"

const ICONS: ToasterProps["icons"] = {
  success: <Icon name="circle-check" />,
  info: <Icon name="info" />,
  warning: <Icon name="triangle-alert" />,
  error: <Icon name="octagon-x" />,
  loading: <Icon name="loader-circle" className="animate-spin motion-reduce:animate-none" />,
}

const STYLE = {
  "--normal-bg": "var(--ax-surface)",
  "--normal-text": "var(--ax-text)",
  "--normal-border": "var(--ax-border)",
  "--border-radius": "var(--ax-radius)",
} as React.CSSProperties

// `expand` keeps the toasts laid out the same with or without the pointer
// (#3225): Sonner otherwise re-stacks them on hover at the height measured
// when each one opened, the edge moves under the pointer and the toast
// flickers. Hover still pauses a timed toast; leaving starts it again.
// `ax-toaster` hooks the close button's look (styles.css, #3225): the
// toaster renders outside `.ax-hub`, so the Hub's utility classes would not
// reach it.
// The bottom offset stands the toasts above a docked chat box (#3240,
// ui/toast-lift.ts); Sonner's own 24 px / 16 px stay underneath.
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      className="ax-toaster"
      position="bottom-right"
      expand
      offset={{ bottom: `calc(24px + var(${LIFT_VAR}, 0px))` }}
      mobileOffset={{ bottom: `calc(16px + var(${LIFT_VAR}, 0px))` }}
      icons={ICONS}
      style={STYLE}
      {...props}
    />
  )
}
