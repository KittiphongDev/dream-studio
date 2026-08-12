import { useEffect, useRef } from 'react'

import styles from './ContextMenu.module.css'

/**
 * A right-click menu.
 *
 * Rendered in the page rather than as a native Electron menu because its items are
 * per-object and some are richer than a label — the track menu carries a colour swatch
 * row. A native menu would need an IPC round trip per open and could not host that.
 */

export interface MenuItem {
  label: string
  onSelect?: () => void
  disabled?: boolean
  /** Renders a divider instead of an item. */
  separator?: boolean
  danger?: boolean
}

export interface ContextMenuProps {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
  children?: React.ReactNode
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  children,
}: ContextMenuProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  // Close on anything that means "I'm done with this menu".
  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  // Keep the menu on screen when opened near an edge.
  useEffect(() => {
    const element = ref.current
    if (!element) return

    const bounds = element.getBoundingClientRect()
    if (bounds.right > window.innerWidth) {
      element.style.left = `${Math.max(0, window.innerWidth - bounds.width - 4)}px`
    }
    if (bounds.bottom > window.innerHeight) {
      element.style.top = `${Math.max(0, window.innerHeight - bounds.height - 4)}px`
    }
  }, [])

  return (
    <div ref={ref} className={styles.menu} style={{ left: x, top: y }} role="menu">
      {items.map((item, index) =>
        item.separator ? (
          <div key={index} className={styles.separator} />
        ) : (
          <button
            key={index}
            type="button"
            role="menuitem"
            className={`${styles.item} ${item.danger ? styles.danger : ''}`}
            disabled={item.disabled}
            onClick={() => {
              item.onSelect?.()
              onClose()
            }}
          >
            {item.label}
          </button>
        ),
      )}
      {children}
    </div>
  )
}

/** Colour picker row, used by the track menu. */
export function ColorSwatches({
  count,
  onPick,
}: {
  count: number
  onPick: (index: number) => void
}): React.JSX.Element {
  return (
    <div className={styles.swatches}>
      {Array.from({ length: count }, (_, index) => (
        <button
          key={index}
          type="button"
          className={styles.swatch}
          style={{ background: `var(--trk-${index})` }}
          aria-label={`Colour ${index + 1}`}
          onClick={() => onPick(index)}
        />
      ))}
    </div>
  )
}
