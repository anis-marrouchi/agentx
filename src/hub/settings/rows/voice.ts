// Settings › Voice (#2796): the rows the pane draws, the one source search
// reads (panes.ts, condition 1).
import type { SettingsRowDef } from "../panes"

export const VOICE_ROWS = [
  { id: "talk", label: "Talking with the orb", help: "How the orb listens and answers. Applies at the next talk, no restart.", words: "voice orb talk integrations engine provider" },
  { id: "vo-engine", label: "Talk engine", help: "This computer waits for your turn. Qwen Live, Gemini Live and Agent voice listen while they speak. Captions only acts, and never speaks.", words: "voice engine duplex qwen gemini google live classic agent claude provider integrations switch caption mode silent text screen actions control" },
  { id: "vo-live-model", label: "Engine model", words: "voice live model qwen realtime claude talk model sonnet haiku lighter" },
  { id: "vo-live-voice", label: "Engine voice", words: "voice live speaker qwen" },
  { id: "vo-live-screen", label: "Share my screen with Gemini", help: "Gemini sees the window in front during a talk. It uses more paid tokens.", words: "voice gemini live screen share video picture window cost tokens" },
  { id: "vo-classic-stt", label: "Speech to text", help: "Automatic tries ElevenLabs when a key is set, then uses the local engine. OpenAI, Gemini and Google Cloud are picked by name.", words: "whisper mlx local install mac parakeet transcription stt elevenlabs openai gemini google cloud" },
  { id: "vo-stt", label: "Hears with", help: "Writes down what you say, with Agent voice or Captions only.", words: "voice speech to text stt transcribe scribe whisper mlx local this computer openai elevenlabs provider" },
  { id: "vo-stt-model", label: "Hearing model", words: "voice stt model scribe transcribe" },
  { id: "vo-tts", label: "Speaks with", help: "Says the agent's answers in an Agent voice talk.", words: "voice text to speech tts openai elevenlabs siri mac windows this computer provider" },
  { id: "vo-tts-model", label: "Speaking model", words: "voice tts model flash" },
  { id: "vo-tts-voice", label: "Voice", help: "Empty keeps each agent's own voice.", words: "voice tts speaker pick" },
  { id: "vo-provider", label: "Speaking voice", help: "Who speaks classic answers, narration and calls: the Mac's voices or ElevenLabs.", words: "voice provider elevenlabs system mac say tts integrations" },
  { id: "vo-orb-text", label: "Always show the orb's text", help: "Off: the words show while you point at the orb. Calls and live talks always show.", words: "voice orb text words pill hover pin always show caption" },
  { id: "keys", label: "Service keys", help: "Kept in this machine's .env and never shown again.", words: "voice keys secret token credentials api integrations" },
  { id: "key-elevenlabs", label: "ElevenLabs", words: "elevenlabs key secret token credentials integrations" },
  { id: "key-openai", label: "OpenAI", words: "openai key secret token credentials integrations" },
  { id: "key-gemini", label: "Gemini Live", help: "A Google AI Studio key. Live Duplex bills each second of the talk.", words: "gemini google ai studio live duplex key secret token credentials integrations" },
  { id: "qwen", label: "Qwen Live", help: "Alibaba Cloud Model Studio. Qwen bills each second of audio.", words: "qwen alibaba model studio live duplex integrations" },
  { id: "qw-key", label: "API key", help: "Kept in this machine's .env and never shown again.", words: "qwen key secret token credentials integrations" },
  { id: "qw-workspace", label: "Workspace", help: "The first part of your Model Studio endpoint's address, such as llm-… or ws-….", words: "qwen workspace endpoint host" },
  { id: "qw-region", label: "Region", words: "qwen region singapore beijing ap-southeast-1 cn-beijing" },
  { id: "qw-test", label: "Test the connection", help: "Opens a Qwen Live session with the saved settings, then closes it.", words: "qwen test check connection key" },
  { id: "qw-model", label: "Model", help: "Empty uses qwen-audio-3.1-live.", words: "qwen model", open: "qwen-advanced" },
] as const satisfies readonly SettingsRowDef[]
