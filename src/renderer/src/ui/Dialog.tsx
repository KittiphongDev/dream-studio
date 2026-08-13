import { useEffect, useRef, useState } from 'react'

import styles from './Dialog.module.css'

/**
 * In-app confirm and prompt dialogs.
 *
 * These replace the browser built-ins for two separate reasons:
 *
 *   - `window.prompt` **does not exist in Electron**. It returns nothing and shows
 *     nothing, which is why renaming appeared to be broken — the handler ran, got
 *     null, and did nothing.
 *   - `window.confirm` does work, but draws an OS dialog titled "dreamstudio" in the
 *     system theme, which lands in the middle of a dark custom-chrome app looking like
 *     it belongs to another program.
 *
 * A promise-returning imperative API is deliberate: the call sites read the same as
 * the built-ins they replace (`await confirmDialog(...)`), so adopting them doesn't
 * mean restructuring every menu handler into state machines.
 */

interface ConfirmRequest {
  kind: 'confirm'
  title: string
  body?: string
  confirmLabel: string
  danger: boolean
  resolve: (ok: boolean) => void
}

interface PromptRequest {
  kind: 'prompt'
  title: string
  label: string
  initial: string
  confirmLabel: string
  resolve: (value: string | null) => void
}

type Request = ConfirmRequest | PromptRequest

let publish: ((request: Request | null) => void) | null = null

/** Ask for confirmation. Resolves false if dismissed. */
export function confirmDialog(options: {
  title: string
  body?: string
  confirmLabel?: string
  danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!publish) {
      resolve(false)
      return
    }
    publish({
      kind: 'confirm',
      title: options.title,
      body: options.body,
      confirmLabel: options.confirmLabel ?? 'Delete',
      danger: options.danger ?? true,
      resolve,
    })
  })
}

/** Ask for a line of text. Resolves null if dismissed. */
export function promptDialog(options: {
  title: string
  label: string
  initial?: string
  confirmLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    if (!publish) {
      resolve(null)
      return
    }
    publish({
      kind: 'prompt',
      title: options.title,
      label: options.label,
      initial: options.initial ?? '',
      confirmLabel: options.confirmLabel ?? 'Rename',
      resolve,
    })
  })
}

/** Mounted once, near the root. Renders whichever dialog has been asked for. */
export function DialogHost(): React.JSX.Element | null {
  const [request, setRequest] = useState<Request | null>(null)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    publish = (next) => {
      setRequest(next)
      if (next?.kind === 'prompt') setDraft(next.initial)
    }
    return () => {
      publish = null
    }
  }, [])

  useEffect(() => {
    if (request?.kind === 'prompt') inputRef.current?.select()
  }, [request])

  if (!request) return null

  const close = (): void => setRequest(null)

  const cancel = (): void => {
    if (request.kind === 'confirm') request.resolve(false)
    else request.resolve(null)
    close()
  }

  const accept = (): void => {
    if (request.kind === 'confirm') {
      request.resolve(true)
    } else {
      const value = draft.trim()
      request.resolve(value.length > 0 ? value : null)
    }
    close()
  }

  return (
    <div
      className={styles.backdrop}
      role="presentation"
      // Clicking the backdrop dismisses, matching every other dialog in the app.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) cancel()
      }}
    >
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        onKeyDown={(event) => {
          if (event.key === 'Escape') cancel()
          if (event.key === 'Enter' && request.kind === 'prompt') accept()
        }}
      >
        <h2 className={styles.title}>{request.title}</h2>

        {request.kind === 'confirm' ? (
          request.body && <p className={styles.body}>{request.body}</p>
        ) : (
          <label className={styles.field}>
            {request.label}
            <input
              ref={inputRef}
              value={draft}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
        )}

        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={cancel}>
            Cancel
          </button>
          <button
            type="button"
            autoFocus={request.kind === 'confirm'}
            className={`${styles.button} ${
              request.kind === 'confirm' && request.danger ? styles.danger : styles.primary
            }`}
            onClick={accept}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
