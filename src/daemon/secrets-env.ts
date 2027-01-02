import { readDotenv, setDotenvKey } from "@/utils/dotenv"
import { useDotEnvValue } from "./config"

// --- A secret typed in Settings goes to .env (#2487 C1) ---
//
// The helper every channel's save uses (Telegram first; the other channels'
// dialogs in a later slice). The value is never sent back, logged or put in
// an error. The daemon picks a new or changed value up at its next reload
// (config.ts loadDotEnv takes the new value of a key that came from .env).
// Rules:
//   - a NEW name must not be set anywhere yet (.env or this process), so the
//     route cannot overwrite PATH, ANTHROPIC_API_KEY or any other key;
//   - an EXISTING name may be replaced only with `replace: true` and only when
//     agentx.json refers to it as `${NAME}`.

export const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/

export interface EnvSecretInput { name?: unknown; value?: unknown; replace?: unknown }
export interface EnvSecretDeps {
  envPath: string
  /** Names agentx.json refers to as `${NAME}`. */
  referenced: ReadonlySet<string>
  env?: NodeJS.ProcessEnv
}
export class EnvSecretError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** Write one secret. Returns its name, never its value. */
export function writeEnvSecret(input: EnvSecretInput, deps: EnvSecretDeps): { name: string; set: true; replaced: boolean } {
  const env = deps.env ?? process.env
  const name = typeof input.name === "string" ? input.name.trim() : ""
  const value = typeof input.value === "string" ? input.value.trim() : ""
  if (!ENV_NAME_RE.test(name)) throw new EnvSecretError("Give the variable name in capitals, such as TG_SUPPORT_BOT_TOKEN.")
  if (!value || /[\r\n]/.test(value)) throw new EnvSecretError("The secret must be one line.")
  const exists = !!readDotenv(deps.envPath)[name] || !!env[name]
  if (exists) {
    if (input.replace !== true) throw new EnvSecretError(`${name} is already set. Use Replace to change it.`, 409)
    if (!deps.referenced.has(name)) throw new EnvSecretError(`${name} is not used by agentx.json, so Settings does not change it.`, 403)
  }
  setDotenvKey(deps.envPath, name, value)
  useDotEnvValue(name, value, env)
  return { name, set: true, replaced: exists }
}

/** Every `${NAME}` agentx.json refers to, anywhere in the file. */
export function referencedEnvNames(rawConfig: unknown): Set<string> {
  const out = new Set<string>()
  const text = JSON.stringify(rawConfig ?? {})
  for (const m of text.matchAll(/\$\{([A-Z_][A-Z0-9_]*)\}/g)) out.add(m[1])
  return out
}
