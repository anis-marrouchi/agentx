// What the Hub uses of @openuidev/react-lang 1.2.1 and zod/v4 (see
// openui.js). Hand-written, because their own type files need TypeScript 5.
// Schemas are opaque here: each part types its props itself.
import type { FC, ReactNode } from "react"

/** A zod/v4 schema or builder, untyped: built and handed to OpenUI, never
 *  read by the Hub (`z.object({...})`, `.optional()`, `.describe()`...). */
export interface Schema { (...args: unknown[]): Schema; [method: string]: Schema }

export const z: Schema

export interface DefinedComponent {
  name: string
  description: string
  props: Schema
  /** For a parent's schema: `z.array(Child.ref)`. */
  ref: Schema
}

export function defineComponent<P>(config: {
  name: string
  description: string
  props: Schema
  component: FC<{ props: P; renderNode: (value: unknown) => ReactNode }>
}): DefinedComponent

export interface Library {
  root: string
  toJSONSchema(): object
  prompt(options?: { preamble?: string; additionalRules?: string[]; examples?: string[] }): string
}

export function createLibrary(definition: { components: DefinedComponent[]; root: string }): Library

export interface ParseResult {
  root: unknown | null
  meta: { incomplete: boolean; unresolved: string[]; errors: { code: string; message?: string }[] }
}

export function createParser(schema: object, root: string): { parse(source: string): ParseResult }

/** Built-in action steps; `steps.ToAssistant.ref` is a slot that takes
 *  only @ToAssistant(message, context?). */
export const steps: { ToAssistant: { ref: Schema }; OpenUrl: { ref: Schema } }

/** True while the answer is still being written. */
export function useIsStreaming(): boolean

export const Renderer: FC<{ response: string | null; library: Library; isStreaming?: boolean }>
