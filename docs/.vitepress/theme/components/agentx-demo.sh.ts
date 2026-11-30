// The `agentx` command inside the browser guest (#2546). A busybox sh
// script with scripted replies: no model, no key, no network. It follows
// the same honesty contract as `agentx demo` (src/commands/demo.ts): only
// the replies are fake, and every reply says so.
export const AGENTX_DEMO_SH = String.raw`#!/bin/sh
say() { printf '\033[36m%s\033[0m %s\n' "$1" "$2"; }
note() { printf '\033[2m%s\033[0m\n' "$*"; }
case "$1" in
  ""|help|-h|--help)
    cat <<'EOF'
AgentX (browser demo): put the coding agent you already use on call.

  agentx status          the agents on this demo node
  agentx ask "<text>"    ask CX something (scripted reply)
  agentx demo            play the checkout-is-broken scenario
  agentx install         how to install the real AgentX

This page runs real Linux in your browser. The replies are scripted:
no model, no key, nothing leaves your device.
EOF
    ;;
  --version|-v) echo "agentx demo (browser, scripted replies)" ;;
  status)
    echo "node      browser-demo (Alpine Linux on unkernel, in this tab)"
    echo "agents    cx       CX       customer-facing coordinator   idle"
    echo "          builder  Builder  fixes code, opens merge requests  idle"
    echo "model     none (scripted demo replies)"
    ;;
  ask)
    shift; q="$*"; [ -z "$q" ] && { echo 'usage: agentx ask "<text>"'; exit 2; }
    say "you>" "$q"; sleep 1
    say "cx>" "I read: \"$q\". In a real install I would answer from your repo, wiki and issues, and ask you before anything that matters. [scripted demo reply]"
    ;;
  demo)
    say "you>" "Customer reports checkout is broken and CI is red on demo/shop. Handle it."; sleep 1
    say "cx>" "Triaged: checkout.test.ts fails on Node 22. Handing the fix to @builder."; sleep 1
    note "  -> mesh hop: cx sends the task to builder"; sleep 1
    say "builder>" "Found it: the price rounding changed in Node 22. Fix pushed, CI green. MR !47 waits for your approval: no agent merges on its own."; sleep 1
    say "cx>" "Drafted the customer update. It waits for your approval before it is sent."; sleep 1
    note "  [approval] send the customer update?  (in a real install you answer in chat or the dashboard)"
    note "scripted demo replies; the real AgentX runs this with your own coding agent"
    ;;
  install)
    echo "On your own machine (Node 22.19 or newer):"
    echo "  npm install -g agentix-cli@latest"
    echo "Docs: https://agentx-docs.pages.dev/install"
    ;;
  *) echo "agentx: '$1' is not in the browser demo. Try: agentx help"; exit 2 ;;
esac
`
