import { useEffect, useRef, useState } from 'react'

import { keyOf, SHORTCUTS, useShortcuts, type ShortcutId } from '../state/shortcuts'
import styles from './Shortcuts.module.css'

/** Keys that would trap the user if they were bound to anything. */
const FORBIDDEN = new Set(['Tab', 'Escape'])

/**
 * The keyboard settings.
 *
 * Rebinding captures the next key pressed rather than asking anyone to type a name for
 * it — nobody knows whether their key is called "Del", "Delete" or "Forward Delete",
 * and a field that accepts free text accepts wrong text.
 */
export function Shortcuts(): React.JSX.Element {
  const { bindings, rebind, resetAll } = useShortcuts()
  const [capturing, setCapturing] = useState<ShortcutId | null>(null)
  const [rejected, setRejected] = useState<string | null>(null)

  // Captured on the window during the capture pass, so a shortcut can be rebound to a
  // key that some other handler would otherwise swallow first.
  useEffect(() => {
    if (!capturing) return undefined

    function onKeyDown(event: KeyboardEvent): void {
      event.preventDefault()
      event.stopPropagation()

      // A bare modifier is someone on their way to a combination, not a finished one.
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return

      if (event.key === 'Escape') {
        setCapturing(null)
        setRejected(null)
        return
      }

      const key = keyOf(event)
      if (FORBIDDEN.has(key)) {
        setRejected(`${key} is reserved — it would leave you with no way out.`)
        return
      }

      rebind(capturing as ShortcutId, key)
      setCapturing(null)
      setRejected(null)
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [capturing, rebind])

  const groups = ['Transport', 'Tools', 'Editing'] as const

  return (
    <div className={styles.shortcuts}>
      <div className={styles.head}>
        <span className={styles.title}>Keyboard shortcuts</span>
        <span className={styles.hint}>
          {capturing ? 'Press a key — Escape to cancel' : 'Click a key to change it'}
        </span>
        <button type="button" className={styles.reset} onClick={resetAll}>
          Reset all
        </button>
      </div>

      {rejected && <p className={styles.rejected}>{rejected}</p>}

      {groups.map((group) => (
        <section key={group} className={styles.group}>
          <h3 className={styles.groupName}>{group}</h3>
          {SHORTCUTS.filter((spec) => spec.group === group).map((spec) => (
            <Row
              key={spec.id}
              label={spec.label}
              hint={spec.hint}
              value={bindings[spec.id]}
              capturing={capturing === spec.id}
              onCapture={() => {
                setRejected(null)
                setCapturing(spec.id)
              }}
            />
          ))}
        </section>
      ))}
    </div>
  )
}

function Row({
  label,
  hint,
  value,
  capturing,
  onCapture,
}: {
  label: string
  hint?: string
  value: string
  capturing: boolean
  onCapture: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null)

  return (
    <div className={styles.row}>
      <span className={styles.label}>
        {label}
        {hint && <span className={styles.rowHint}>{hint}</span>}
      </span>
      <button
        ref={ref}
        type="button"
        className={`${styles.key} ${capturing ? styles.capturing : ''} ${
          value ? '' : styles.unbound
        }`}
        onClick={onCapture}
        title={`Change the shortcut for ${label}`}
      >
        {capturing ? 'Press a key…' : value || 'Unbound'}
      </button>
    </div>
  )
}
