import Anthropic from '@anthropic-ai/sdk'

import type { AssistantEvent } from '../../shared/assistant'
import { describeSong } from '../../shared/song'
import { toolsAsJsonSchema } from '../../shared/tools/definitions'
import type { SongStore } from '../song/store'
import { executeTool } from '../tools/registry'

/**
 * The in-app assistant.
 *
 * A manual tool-use loop rather than the SDK's tool runner: every tool call has to
 * surface in the activity feed as it happens, paired with the history entry that
 * reverts it, and the loop is the natural place to do that.
 */

const MODEL = 'claude-opus-5'

/** Streaming, so a long composition can't hit an HTTP timeout mid-answer. */
const MAX_TOKENS = 64_000

/** A composition takes a handful of calls; this is a runaway guard, not a budget. */
const MAX_TURNS = 24

const SYSTEM_PROMPT = `You are the assistant inside DreamStudio, a desktop music studio. You compose and edit music by calling tools that change a structured song document, and the user hears the result immediately.

## How the song works

A song has tracks; each track holds clips; clips reference reusable patterns of notes. Write a pattern once and place it many times — placing four clips of one pattern is right, writing the same notes four times is not.

Bars count from 1. Notes are named like C4 (middle C), F#2, Bb3. Durations are note values: 4n quarter, 8n eighth, 4n. dotted quarter, 8t triplet.

## How to work

Call get_song when you don't already know what is in the project. Prefer chord_progression and drum_pattern over writing notes by hand — they keep the harmony diatonic and the groove idiomatic, and they are much less error-prone than raw note maths.

Build something complete. A two-bar loop is not a song: give it sections, and let the arrangement develop rather than repeating one bar forever. Choose a tempo and key that suit what was asked.

Deliver what was asked, at the scope intended. If the user asks for a bass line, add a bass line — do not also rework the drums because you think it would sound better. If you believe something else is wrong, say so in a sentence and leave it alone.

## How to talk

Keep replies to a sentence or two. Every change you make is already listed in the interface, so do not narrate your tool calls or recap what you just did. Say what you made and anything the user genuinely needs to know, then stop.`

export class Assistant {
  private history: Anthropic.Beta.BetaMessageParam[] = []
  private client: Anthropic | null = null
  private key: string | null = null

  /**
   * `loadKey` is injected so the assistant has no Electron dependency: the desktop app
   * reads the OS keychain, the web build reads the browser's storage.
   */
  constructor(
    private readonly store: SongStore,
    private readonly loadKey: () => Promise<string | null>,
  ) {}

  /** Forget the conversation. The song is untouched — it lives in the store. */
  reset(): void {
    this.history = []
  }

  private async getClient(): Promise<Anthropic> {
    const key = await this.loadKey()
    if (!key) {
      throw new Error('No API key set. Add your Anthropic API key in Settings to use the assistant.')
    }

    // Rebuild only when the key changes, so the client (and its connection pool)
    // is not recreated on every message.
    if (!this.client || this.key !== key) {
      // The web build calls the API straight from the page with the user's own key.
      // Harmless in Electron's main process, where there is no browser to guard.
      this.client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true })
      this.key = key
    }
    return this.client
  }

  async send(prompt: string, emit: (event: AssistantEvent) => void): Promise<void> {
    let client: Anthropic
    try {
      client = await this.getClient()
    } catch (error) {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) })
      return
    }

    // Everything this turn appends is discarded if the turn doesn't complete. A
    // mid-conversation system message is only legal as the last entry or directly
    // before an assistant turn, so a turn abandoned after the push below would leave
    // one stranded mid-history and every later turn would be rejected.
    const checkpoint = this.history.length

    this.history.push({ role: 'user', content: prompt })

    // The song changes between turns. Sent as a mid-conversation system message
    // rather than folded into the top-level system prompt, so the cached prefix
    // survives every edit instead of being invalidated by each one.
    this.history.push({
      role: 'system',
      content: `Current state of the song:\n\n${describeSong(this.store.getSong(), 'outline')}`,
    })

    const tools = toolsAsJsonSchema().map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as Anthropic.Beta.BetaTool['input_schema'],
    }))

    try {
      for (let turn = 0; turn < MAX_TURNS; turn += 1) {
        const stream = client.beta.messages.stream({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          system: SYSTEM_PROMPT,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'high' },
          tools,
          messages: this.history,
          // Re-runs a request on another model if safety classifiers decline it,
          // rather than surfacing a dead end to the user.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        })

        for await (const event of stream) {
          if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
            emit({ type: 'thinking' })
          }
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            emit({ type: 'text', text: event.delta.text })
          }
        }

        const message = await stream.finalMessage()

        // Checked before reading content: a refused response has no usable content,
        // and indexing into it would throw rather than explain.
        if (message.stop_reason === 'refusal') {
          this.rewindIfUnanswered(checkpoint)
          emit({
            type: 'error',
            message: 'That request was declined. Try rephrasing what you want musically.',
          })
          return
        }

        this.history.push({ role: 'assistant', content: message.content })

        const toolUses = message.content.filter(
          (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use',
        )

        if (toolUses.length === 0) {
          emit({ type: 'done' })
          return
        }

        const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
        for (const toolUse of toolUses) {
          const before = this.store.getHistory()[0]?.id ?? null
          const result = executeTool(toolUse.name, toolUse.input, {
            store: this.store,
            source: 'ai',
          })
          const after = this.store.getHistory()[0]?.id ?? null

          emit({
            type: 'action',
            label: result.text,
            ok: result.ok,
            // Only when this call actually changed the document — a read like
            // get_song has nothing to revert.
            historyId: after !== before ? after : null,
          })

          results.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: result.text,
            is_error: !result.ok,
          })
        }

        this.history.push({ role: 'user', content: results })
      }

      emit({
        type: 'error',
        message: `Stopped after ${MAX_TURNS} steps without finishing. Try asking for something smaller.`,
      })
    } catch (error) {
      this.rewindIfUnanswered(checkpoint)
      emit({ type: 'error', message: describeApiError(error) })
    }
  }

  /**
   * Drop an unanswered turn.
   *
   * Only when the model never replied. Once it has, the history ends with an assistant
   * turn or a tool result — both legal successors to the song message, and both worth
   * keeping, because any tool call in them has already changed the document.
   */
  private rewindIfUnanswered(checkpoint: number): void {
    if (this.history.length === checkpoint + 2) this.history.length = checkpoint
  }
}

/** Turn an SDK error into something a musician can act on. */
function describeApiError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) {
    return 'That API key was rejected. Check it in Settings.'
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'Rate limited by the API. Wait a moment and try again.'
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Could not reach the API. Check your internet connection.'
  }
  if (error instanceof Anthropic.APIError) {
    return `The API returned an error: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}
