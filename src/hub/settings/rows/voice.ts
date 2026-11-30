// Settings › Voice (#2796): the rows the pane draws, the one source search
// reads (panes.ts, condition 1).
import type { SettingsRowDef } from "../panes"

export const VOICE_ROWS = [
  { id: "talk", label: "Talking with the orb", help: "How the orb listens and answers. Applies at the next talk, no restart.", words: "voice orb talk integrations engine provider" },
  { id: "vo-engine", label: "Talk engine", help: "Classic waits for your turn. Qwen Live listens while it speaks and keeps talking while an agent works.", words: "voice engine duplex qwen live classic elevenlabs integrations switch" },
  { id: "vo-provider", label: "Speaking voice", help: "Who speaks classic answers, narration and calls: the Mac's voices or ElevenLabs.", words: "voice provider elevenlabs system mac say tts integrations" },
  { id: "qwen", label: "Qwen Live", help: "Alibaba Cloud Model Studio. Qwen bills each second of audio.", words: "qwen alibaba model studio live duplex integrations" },
  { id: "qw-key", label: "API key", help: "Kept in this machine's .env and never shown again.", words: "qwen key secret token credentials integrations" },
  { id: "qw-workspace", label: "Workspace", help: "The first part of your Model Studio endpoint's address, such as llm-… or ws-….", words: "qwen workspace endpoint host" },
  { id: "qw-region", label: "Region", words: "qwen region singapore beijing ap-southeast-1 cn-beijing" },
  { id: "qw-test", label: "Test the connection", help: "Opens a Qwen Live session with the saved settings, then closes it.", words: "qwen test check connection key" },
  { id: "qw-model", label: "Model", help: "Empty uses qwen-audio-3.1-live.", words: "qwen model", open: "qwen-advanced" },
] as const satisfies readonly SettingsRowDef[]
