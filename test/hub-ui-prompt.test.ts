// Hub OpenUI prompt rule (#3081 PR 2): generated from answerLibrary.prompt()
// (local, no cloud: true) and injected only on written Hub/desktop chat turns.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { OPENUI_PROMPT_PATH, openuiPromptSource } from "../scripts/gen-openui-prompt"
import { HUB_UI_PROMPT } from "../src/agents/openui-prompt.generated"
import { HUB_VISUAL_PROMPT } from "../src/agents/visual-answers"
import { hubUiReplyPrompt } from "../src/agents/registry"
import { buildHubUiPrompt } from "../src/hub/shell/answer-parts"

describe("OpenUI generated prompt", () => {
  it("stays in sync with answerLibrary.prompt() via pnpm gen:openui-prompt", () => {
    const onDisk = readFileSync(resolve(process.cwd(), OPENUI_PROMPT_PATH), "utf-8")
    expect(onDisk, "run pnpm gen:openui-prompt and commit the file").toBe(openuiPromptSource())
    expect(HUB_UI_PROMPT).toBe(buildHubUiPrompt())
  })

  it("teaches the local Hub parts inside ```openui fences and keeps markdown default", () => {
    expect(HUB_UI_PROMPT).toContain("[Hub UI replies]")
    expect(HUB_UI_PROMPT).toContain("```openui")
    expect(HUB_UI_PROMPT).toContain("data-shaped")
    expect(HUB_UI_PROMPT).toContain("plain markdown")
    for (const part of ["Stack(", "Text(", "UsageMeter(", "MetricsRow(", "Chart(", "Cards(", "Form("]) {
      expect(HUB_UI_PROMPT).toContain(part)
    }
    for (const part of ["Row(", "Table("]) expect(HUB_UI_PROMPT).toContain(part)
    // Local library.prompt() only — never OpenUI Cloud config.
    expect(HUB_UI_PROMPT).not.toContain("openui:config")
  })

  it("makes UI the default for data-shaped answers and lets made-up examples through only when labelled (#3081 step 2)", () => {
    expect(HUB_UI_PROMPT).not.toContain("only when the answer is data-shaped")
    expect(HUB_UI_PROMPT).toContain("Use UI by default for data-shaped answers")
    expect(HUB_UI_PROMPT).toContain("say in the answer that they are made up")
    expect(HUB_UI_PROMPT).toContain("Never present made-up data as real")
    expect(HUB_UI_PROMPT).toContain("an https address you were given")
  })
})

describe("hubUiReplyPrompt", () => {
  it("injects the prompt on written Hub/desktop chat turns", () => {
    const both = HUB_UI_PROMPT + "\n\n" + HUB_VISUAL_PROMPT
    expect(hubUiReplyPrompt(undefined, "dashboard", "assistant")).toBe(both)
    expect(hubUiReplyPrompt(true, "dashboard", "assistant")).toBe(both)
  })

  it("leaves the rule for visuals out when visualAnswers is off, and no longer keeps explanations plain (#3967)", () => {
    expect(hubUiReplyPrompt(true, "dashboard", "assistant", false)).toBe(HUB_UI_PROMPT)
    expect(HUB_UI_PROMPT).not.toContain("explanations")
  })

  it("stays empty when richMessages is false", () => {
    expect(hubUiReplyPrompt(false, "dashboard", "assistant")).toBe("")
  })

  it("stays empty on non-chat dashboard turns", () => {
    expect(hubUiReplyPrompt(true, "dashboard", "wiki-curator")).toBe("")
    expect(hubUiReplyPrompt(true, "dashboard", undefined)).toBe("")
    expect(hubUiReplyPrompt(true, "dashboard", "")).toBe("")
  })

  it("stays empty on voice, desktop orb, phone app, GitLab, WhatsApp, Telegram and other channels", () => {
    const nonHub = [
      "voice",
      "desktop",
      "app",
      "gitlab",
      "github",
      "whatsapp",
      "telegram",
      "discord",
      "email",
      "a2a",
      "cron",
      "requests",
      "approvals",
      "web-chat",
      "workflow-editor",
      "events",
      undefined,
    ]
    for (const ch of nonHub) {
      expect(hubUiReplyPrompt(undefined, ch, "assistant"), `channel=${String(ch)}`).toBe("")
      expect(hubUiReplyPrompt(true, ch, `${ch ?? ""}:1`), `channel=${String(ch)}`).toBe("")
    }
  })

  it("wires hubUiReplyPrompt next to richReplyPrompt and marks spoken Hub/orb turns as voice", () => {
    const registrySrc = readFileSync(resolve(process.cwd(), "src/agents/registry.ts"), "utf-8")
    expect(registrySrc).toContain('const surface = task.context?.via === "voice" ? "voice" : channel')
    expect(registrySrc).toContain("hubUiReplyPrompt(def.richMessages, surface, chatId, visualsOn(this.config.visualAnswers, def))")
    const daemonSrc = readFileSync(resolve(process.cwd(), "src/daemon/index.ts"), "utf-8")
    expect(daemonSrc).toContain('operatorContext({ channel: "dashboard", chatId: "assistant", sender: "operator", ...(body?.spoken === true ? { via: "voice" as const } : {}) })')
  })
})
