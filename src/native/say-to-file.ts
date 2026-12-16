// --- This computer's voice into a WAV file, for a live talk (#3396) ---
//
// How each OS writes a line (read from stdin) to `out` as 24 kHz mono
// PCM16 WAV. macOS: `say -o`, through the shared Siri script when there is
// one (it switches to a Siri voice and holds the speaker lock). Windows:
// SAPI from PowerShell. Other systems have no voice here.

export interface SayToFile {
  /** The voice id; empty is the OS default voice. */
  voiceId: string
  /** A Siri voice, which plain `say -v` cannot pick. */
  siri: boolean
  /** Speed, 1 = normal. */
  rate?: number
  /** The same speed in words per minute for `say`, or null for normal. */
  wpm: number | null
  out: string
  /** The shared Siri script's path, or null when it is not there. */
  script: string | null
}

export function sayToFileCommand(o: SayToFile, platform: NodeJS.Platform): [string, string[], Record<string, string>] {
  if (platform === "win32") {
    // Names travel in the environment, never in the script's text.
    const env: Record<string, string> = { AGENTX_SAY_OUT: o.out, AGENTX_SAY_VOICE: o.voiceId }
    if (o.rate && o.rate !== 1) env.AGENTX_SAY_RATE = String(Math.max(-10, Math.min(10, Math.round((o.rate - 1) * 10))))
    return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SAY], env]
  }
  if (platform !== "darwin") throw new Error("This computer has no voice to speak in a talk: pick ElevenLabs or OpenAI.")
  const env: Record<string, string> = { AGENTX_SAY_OUT: o.out, ...(o.wpm ? { AGENTX_SAY_RATE: String(o.wpm) } : {}) }
  if (o.script) return ["/bin/sh", [o.script, ...(o.voiceId ? [o.voiceId] : [])], env]
  return ["say", [...(o.voiceId && !o.siri ? ["-v", o.voiceId] : []), ...(o.wpm ? ["-r", String(o.wpm)] : []), "-o", o.out, "--file-format=WAVE", "--data-format=LEI16@24000"], {}]
}

/** Windows' own voices (SAPI): the line from stdin into a WAV file. */
export const WINDOWS_SAY = [
  "Add-Type -AssemblyName System.Speech",
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "if ($env:AGENTX_SAY_VOICE) { $s.SelectVoice($env:AGENTX_SAY_VOICE) }",
  "if ($env:AGENTX_SAY_RATE) { $s.Rate = [int]$env:AGENTX_SAY_RATE }",
  "$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
  "$s.SetOutputToWaveFile($env:AGENTX_SAY_OUT, $f)",
  "$s.Speak([Console]::In.ReadToEnd())",
  "$s.Dispose()",
].join("; ")
