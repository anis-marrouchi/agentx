import { resolve } from "path"
import { flagOf, flagValue, tokenize, Unreadable, type Cmd, type Word } from "@/gates/issue-args"

// --- Which merge or push a shell command runs (#3727) ---
//
// Read: `glab mr merge`, `gh pr merge`, the same two through `glab api`,
// `gh api` and `curl`, and `git push`. Only the words are read here, nothing
// is looked up. A command that merges in a way this cannot read is
// `unchecked`: it runs, and the caller logs it.

export type Forge = "gitlab" | "github"

export interface MergeCommand {
  kind: "merge"
  forge: Forge
  /** `group/project`, or GitLab's own number for it; none: the repository of `dir`. */
  project?: string
  /** None: the change of `branch`, or of the branch `dir` is on. */
  number?: number
  branch?: string
  dir: string
}

export interface PushCommand {
  kind: "push"
  dir: string
  remote?: string
  /** `source` is what is pushed, `target` the branch it goes to; none: the
   *  current branch. */
  refs: { source: string; target: string }[]
}

export type PublishCommand = MergeCommand | PushCommand

export interface PublishReading { commands: PublishCommand[]; unchecked: string[] }

/** Could this publish anything at all? Cheap pre-check. */
const CANDIDATE = /\bmerge\b|\baccept\b|\bmergePullRequest\b|\bgit\b[\s\S]*\bpush\b/

/** Every merge and push in `command`, run from `cwd`. Never throws. */
export function readPublishes(command: string, cwd: string): PublishReading {
  const out: PublishReading = { commands: [], unchecked: [] }
  if (CANDIDATE.test(command)) read(command, cwd, out, 0)
  return out
}

const NESTED_MAX = 3
const SHELLS = new Set(["sh", "bash", "zsh"])
/** Words that may stand before the command itself. */
const BEFORE = /^(?:env|command|exec|nohup|sudo|time|do|then|else|if|while|until|!)$/
const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/

function read(command: string, cwd: string, out: PublishReading, depth: number): void {
  let cmds: Cmd[]
  try {
    cmds = tokenize(command)
  } catch (e) {
    out.unchecked.push(`command not read: ${e instanceof Unreadable ? e.message : "parse error"}`)
    return
  }
  const vars = new Map<string, string>()
  let dir = cwd
  for (const cmd of cmds) {
    const words = commandWords(cmd.words.map((w) => fill(w, vars)), vars)
    const tool = words[0]?.text.split("/").pop()
    if (!tool) continue
    try {
      if (tool === "cd") dir = words[1] && !words[1].dynamic ? resolve(dir, words[1].text) : dir
      else if (SHELLS.has(tool)) {
        const at = words.findIndex((w) => /^-\w*c$/.test(w.text))
        if (at > 0 && words[at + 1] && depth < NESTED_MAX) read(words[at + 1].text, dir, out, depth + 1)
      } else {
        const found = readTool(tool, words.slice(1), dir)
        if (found) out.commands.push(found)
      }
    } catch (e) {
      out.unchecked.push(e instanceof Unreadable ? e.message : "arguments not read")
    }
  }
}

/** The words of the command itself; what `X=1` set before it is remembered. */
function commandWords(words: Word[], vars: Map<string, string>): Word[] {
  let at = 0
  for (; at < words.length; at++) {
    const set = ASSIGNMENT.exec(words[at].text)
    if (set && !words[at].dynamic) vars.set(set[1], set[2])
    if (!set && !BEFORE.test(words[at].text)) break
  }
  return words.slice(at)
}

/** `$NAME` and `${NAME}` replaced when the same command set them to a plain
 *  value; the word stays dynamic when anything else in it is not plain. */
function fill(word: Word, vars: Map<string, string>): Word {
  if (!word.dynamic) return word
  const text = word.text.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => vars.get(a ?? b) ?? all)
  return { text, dynamic: /[$`]/.test(text) }
}

function readTool(tool: string, args: Word[], dir: string): PublishCommand | null {
  if (tool === "git") return readPush(args, dir)
  if (tool === "glab" && args[0]?.text === "api") return readApi(args.slice(1), dir, "gitlab")
  if (tool === "gh" && args[0]?.text === "api") return readApi(args.slice(1), dir, "github")
  if (tool === "glab" && args[0]?.text === "mr" && /^(?:merge|accept)$/.test(args[1]?.text ?? "")) return readMerge(args.slice(2), dir, "gitlab")
  if (tool === "gh" && args[0]?.text === "pr" && args[1]?.text === "merge") return readMerge(args.slice(2), dir, "github")
  if (tool === "curl") return readCurl(args)
  return null
}

const literal = (word: Word, what: string): string => {
  if (word.dynamic) throw new Unreadable(`${what} is not written out`)
  return word.text
}

// --- glab mr merge, gh pr merge ---

const MERGE_VALUES: Record<Forge, Set<string>> = {
  gitlab: new Set(["-m", "--message", "--sha", "--squash-message"]),
  github: new Set(["-b", "--body", "-F", "--body-file", "-t", "--subject", "--match-head-commit", "-A", "--author-email"]),
}
const NO_MERGE = new Set(["-h", "--help", "--disable-auto"])

function readMerge(args: Word[], dir: string, forge: Forge): MergeCommand | null {
  let project: string | undefined
  let target: Word | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].text
    const flag = flagOf(arg)
    if (!arg.startsWith("-")) target ??= args[i]
    else if (NO_MERGE.has(arg)) return null
    else if (flag === "-R" || flag === "--repo") {
      const [value, at] = flagValue(args, i, flag)
      project = projectOf(literal(value, "the repository of the merge"))
      i = at
    } else if (MERGE_VALUES[forge].has(flag)) [, i] = flagValue(args, i, flag)
  }
  const named = target ? literal(target, "the number of the merge") : ""
  const link = /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:merge_requests|pull)\/(\d+)/.exec(named)
  if (link) return { kind: "merge", forge, project: link[1].toLowerCase(), number: Number(link[2]), dir }
  const number = /^[!#]?(\d+)$/.exec(named)?.[1]
  return { kind: "merge", forge, project, dir, ...(number ? { number: Number(number) } : named ? { branch: named } : {}) }
}

/** `group/project` of `--repo`: the path, or a link with its host. */
const projectOf = (repo: string) => repo.replace(/^(?:https?:\/\/|git@)[^/:]+[/:]/, "").replace(/\.git$|\/+$/g, "").toLowerCase()

// --- The API forms ---

const MERGE_PATH: Record<Forge, RegExp> = {
  gitlab: /(?:^|\/)projects\/([^/?#\s]+)\/merge_requests\/([^/?#\s]+)\/merge(?:[?#]|$)/,
  github: /(?:^|\/)repos\/([^/?#\s]+\/[^/?#\s]+)\/pulls\/([^/?#\s]+)\/merge(?:[?#]|$)/,
}
/** What gh and glab fill in themselves: the repository of the folder. */
const OWN_REPO = /^(?::(?:id|fullpath|repo)|\{owner\}\/\{repo\}|:owner\/:repo)$/

function mergeAt(path: string, forge: Forge, dir: string): MergeCommand | null {
  const m = MERGE_PATH[forge].exec(path)
  if (!m) return null
  if (/[$`]/.test(m[1])) throw new Unreadable("the repository of the merge is not written out")
  if (!/^\d+$/.test(m[2])) throw new Unreadable("the number of the merge is not written out")
  const project = OWN_REPO.test(m[1]) ? undefined : decodeURIComponent(m[1]).toLowerCase()
  return { kind: "merge", forge, project, number: Number(m[2]), dir }
}

const API_VALUES = new Set(["-H", "--header", "--hostname", "-R", "--repo", "--cache", "-f", "--raw-field", "-F", "--field", "--input", "-q", "--jq", "-t", "--template", "-p", "--preview"])

function readApi(args: Word[], dir: string, forge: Forge): MergeCommand | null {
  let method: Word | undefined
  let path: Word | undefined
  let merges = false
  for (let i = 0; i < args.length; i++) {
    const flag = flagOf(args[i].text)
    if (!args[i].text.startsWith("-")) path ??= args[i]
    else if (flag === "-X" || flag === "--method") [method, i] = flagValue(args, i, flag)
    else if (API_VALUES.has(flag)) {
      const [value, at] = flagValue(args, i, flag)
      merges ||= /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeRequestAccept)\s*\(/.test(value.text)
      i = at
    }
  }
  if (path?.text === "graphql" && merges) throw new Unreadable("a merge through graphql")
  return path && isPut(method) ? mergeAt(path.text, forge, dir) : null
}

/** Merging is a PUT; a method held in a variable may be one. */
const isPut = (method: Word | undefined) => !!method && (method.dynamic || method.text.toUpperCase() === "PUT")

function readCurl(args: Word[]): MergeCommand | null {
  let method: Word | undefined
  for (let i = 0; i < args.length; i++) {
    const flag = flagOf(args[i].text)
    if (args[i].text.startsWith("-") && (flag === "-X" || flag === "--request")) [method, i] = flagValue(args, i, flag)
  }
  if (!isPut(method)) return null
  for (const { text } of args) {
    const found = mergeAt(text, "gitlab", "") ?? mergeAt(text, "github", "")
    if (found) return found
  }
  return null
}

// --- git push ---

const GIT_VALUES = new Set(["-c", "--git-dir", "--work-tree", "--namespace"])
const PUSH_VALUES = new Set(["-o", "--push-option", "--receive-pack", "--exec"])
const PUSHES_NO_BRANCH = new Set(["--tags", "-n", "--dry-run", "-d", "--delete", "-h", "--help"])

function readPush(args: Word[], cwd: string): PushCommand | null {
  let dir = cwd
  let i = 0
  for (; i < args.length && args[i].text.startsWith("-"); i++) {
    const { text } = args[i]
    if (text === "-C" && args[i + 1]) dir = resolve(dir, literal(args[++i], "the folder of the push"))
    else if (GIT_VALUES.has(text)) i++
  }
  if (args[i]?.text !== "push") return null
  const named: string[] = []
  for (i++; i < args.length; i++) {
    const { text } = args[i]
    if (PUSHES_NO_BRANCH.has(text)) return null
    if (PUSH_VALUES.has(text)) i++
    else if (!text.startsWith("-")) named.push(literal(args[i], "what is pushed"))
  }
  const [remote, ...refs] = named
  return { kind: "push", dir, remote, refs: refs.map(refOf).filter((r) => r.source) }
}

/** `main`, `HEAD:main`, `+fix:refs/heads/main`. `:main` deletes: no source. */
function refOf(spec: string): { source: string; target: string } {
  const [source, target = source] = spec.replace(/^\+/, "").split(":")
  return { source, target: target.replace(/^refs\/heads\//, "") }
}
