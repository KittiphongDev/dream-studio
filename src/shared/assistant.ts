/**
 * What the assistant emits as it works.
 *
 * Lives in shared because both sides need it: the main process produces these while
 * running the tool loop, and the renderer renders them. It carries no Electron or
 * Anthropic types on purpose — it is the wire format, not the implementation.
 */
export type AssistantEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking' }
  /** A tool ran. `historyId` links it to the undo entry that reverses it, or is
   *  null for a read that changed nothing. */
  | { type: 'action'; label: string; ok: boolean; historyId: string | null }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** One exchange in the assistant panel. */
export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  actions: AssistantAction[]
  /** Set while the assistant is still producing this message. */
  pending?: boolean
  error?: string
}

export interface AssistantAction {
  label: string
  ok: boolean
  historyId: string | null
  /** Set once the user reverts back to before this action. */
  reverted?: boolean
}
