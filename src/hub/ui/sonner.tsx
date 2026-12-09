// From shadcn/ui (MIT, see NOTICE.md), on Sonner (MIT), restyled on the AgentX tokens.
// Transient confirmations only ("Saved"); anything to read, retry or copy
// stays inline (orca-design P10). Bottom right, lucide icons, the popover
// colours and the one radius. Sonner turns its motion off under
// prefers-reduced-motion itself.
import * as React from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { Icon } from "./icons"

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

// The close button (#3225): 24px with a 32px hit area, the accent surface on
// hover and the border tone while pressed, so a click reads as a click.
// `!` because Sonner's own button styles sit outside the Tailwind layers.
const CLOSE =
  "size-6! text-muted-foreground! hover:bg-accent! hover:text-foreground! active:bg-border! " +
  "transition-colors after:absolute after:-inset-1 after:content-['']"

// `expand` keeps the toasts laid out the same with or without the pointer
// (#3225): Sonner otherwise re-stacks them on hover at the height measured
// when each one opened, the edge moves under the pointer and the toast
// flickers. Hover still pauses a timed toast; leaving starts it again.
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      expand
      icons={ICONS}
      style={STYLE}
      toastOptions={{ classNames: { closeButton: CLOSE } }}
      {...props}
    />
  )
}
