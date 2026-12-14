import { useCallback, useEffect, useRef, useState } from 'react'

import type { AssistantMessage } from '@shared/assistant'

import styles from './Assistant.module.css'

/**
 * The assistant panel.
 *
 * Docked permanently at the width of a real panel rather than floating: prompting is
 * the primary way this instrument is played, so it holds the same rank as the
 * arrangement.
 *
 * Every tool call the assistant makes appears beneath the message that caused it,
 * each with its own revert. Trust in software that rewrites your work is built
 * entirely on seeing what it did and being able to take it back.
 */
export function Assistant(): React.JSX.Element {
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [messages, setMessages] = useState<AssistantMessage[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [thinking, setThinking] = useState(false)

  const threadRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.dreamstudio.assistant.hasKey().then(setHasKey)
  }, [])

  // Keep the newest message in view as it streams in.
  useEffect(() => {
    const thread = threadRef.current
    if (thread) thread.scrollTop = thread.scrollHeight
  }, [messages, thinking])

  useEffect(() => {
    return window.dreamstudio.assistant.onEvent((event) => {
      setMessages((current) => {
        const next = [...current]
        const last = next[next.length - 1]
        // Events only ever apply to the reply being streamed, which is always last.
        if (!last || last.role !== 'assistant') return current

        switch (event.type) {
          case 'text':
            next[next.length - 1] = { ...last, text: last.text + event.text }
            break
          case 'action':
            next[next.length - 1] = {
              ...last,
              actions: [
                ...last.actions,
                { label: event.label, ok: event.ok, historyId: event.historyId },
              ],
            }
            break
          case 'error':
            next[next.length - 1] = { ...last, error: event.message, pending: false }
            break
          case 'done':
            next[next.length - 1] = { ...last, pending: false }
            break
          default:
            return current
        }
        return next
      })

      if (event.type === 'thinking') setThinking(true)
      if (event.type === 'text' || event.type === 'action') setThinking(false)
      if (event.type === 'done' || event.type === 'error') setThinking(false)
    })
  }, [])

  const send = useCallback(async () => {
    const prompt = draft.trim()
    if (!prompt || busy) return

    setDraft('')
    setBusy(true)
    setMessages((current) => [
      ...current,
      { id: `u${Date.now()}`, role: 'user', text: prompt, actions: [] },
      { id: `a${Date.now()}`, role: 'assistant', text: '', actions: [], pending: true },
    ])

    try {
      await window.dreamstudio.assistant.send(prompt)
    } finally {
      setBusy(false)
      setThinking(false)
    }
  }, [draft, busy])

  const revert = useCallback(async (historyId: string) => {
    const reverted = await window.dreamstudio.song.revertTo(historyId)
    if (!reverted) return

    // Everything from this action onward is undone, so strike them all through
    // rather than only the one that was clicked — that is what actually happened.
    setMessages((current) => {
      let reached = false
      return current.map((message) => ({
        ...message,
        actions: message.actions.map((action) => {
          if (action.historyId === historyId) reached = true
          return reached ? { ...action, reverted: true } : action
        }),
      }))
    })
  }, [])

  if (hasKey === null) return <aside className={styles.assistant} />
  if (!hasKey) return <KeySetup onSaved={() => setHasKey(true)} />

  return (
    <aside className={styles.assistant}>
      <div className={styles.head}>
        Assistant
        <button
          type="button"
          className={styles.headButton}
          onClick={() => {
            void window.dreamstudio.assistant.reset()
            setMessages([])
          }}
          disabled={busy || messages.length === 0}
        >
          New chat
        </button>
      </div>

      <div className={styles.thread} ref={threadRef}>
        {messages.length === 0 && (
          <div className={styles.message}>
            <div className={styles.who}>DreamStudio</div>
            <div className={styles.bubble} style={{ color: 'var(--text-mid)' }}>
              Describe what you want to hear and I&apos;ll build it. Try &ldquo;a 90 BPM lo-fi
              beat in F minor with drums, bass and Rhodes&rdquo;.
            </div>
          </div>
        )}

        {messages.map((message) => (
          <div
            key={message.id}
            className={`${styles.message} ${
              message.role === 'user' ? styles.user : styles.assistantMessage
            }`}
          >
            <div className={styles.who}>{message.role === 'user' ? 'You' : 'DreamStudio'}</div>
            {message.text && <div className={styles.bubble}>{message.text}</div>}
            {message.error && <div className={styles.error}>{message.error}</div>}

            {message.actions.length > 0 && (
              <div className={styles.actions}>
                {message.actions.map((action, index) => (
                  <div
                    key={index}
                    className={`${styles.action} ${action.ok ? '' : styles.failed} ${
                      action.reverted ? styles.reverted : ''
                    }`}
                  >
                    <span className={styles.dot} />
                    <span className={styles.what}>{action.label}</span>
                    {action.historyId && !action.reverted && (
                      <button
                        type="button"
                        className={styles.revert}
                        title="Rewind the song to before this change"
                        onClick={() => void revert(action.historyId!)}
                      >
                        Revert
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}

        {thinking && (
          <div className={styles.thinking}>
            <i />
            Thinking
          </div>
        )}
      </div>

      <div className={styles.composer}>
        <div className={styles.field}>
          <textarea
            value={draft}
            placeholder="Describe a change…"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Enter sends; Shift+Enter is a newline, as in every chat app.
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <button
            type="button"
            className={styles.send}
            onClick={() => void send()}
            disabled={busy || draft.trim().length === 0}
            aria-label="Send"
          >
            ↑
          </button>
        </div>
      </div>
    </aside>
  )
}

function KeySetup({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save(): Promise<void> {
    setSaving(true)
    const failure = await window.dreamstudio.assistant.setKey(key)
    setSaving(false)

    if (failure) setError(failure)
    else onSaved()
  }

  return (
    <aside className={styles.assistant}>
      <div className={styles.head}>Assistant</div>
      <div className={styles.setup}>
        <strong>Connect your Anthropic API key</strong>
        <p style={{ margin: 0 }}>
          {window.dreamstudio.platform === 'web'
            ? 'DreamStudio composes with Claude. The key stays in this browser and is only ever sent to Anthropic.'
            : 'DreamStudio composes with Claude. The key is stored encrypted by your operating system and is only ever sent to Anthropic.'}
        </p>
        <input
          type="password"
          value={key}
          placeholder="sk-ant-…"
          spellCheck={false}
          onChange={(event) => {
            setKey(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void save()
          }}
        />
        {error && <div className={styles.setupError}>{error}</div>}
        <button type="button" onClick={() => void save()} disabled={saving || key.trim() === ''}>
          {saving ? 'Saving…' : 'Save key'}
        </button>
        <p className={styles.note}>
          Get one at console.anthropic.com. Usage is billed to your own account.
        </p>
      </div>
    </aside>
  )
}
