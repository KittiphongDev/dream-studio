import { useCallback, useSyncExternalStore } from 'react'

/**
 * Keyboard shortcuts, in one place and rebindable.
 *
 * Scattering `event.key === 'x'` through the views is how an app ends up with two
 * handlers fighting over the same key and no way to tell the user what any of them
 * are. Every binding is declared here, every handler asks this module what a key
 * means, and the settings panel renders the same list it edits.
 *
 * Bindings live in localStorage rather than the song document: they belong to the
 * person, not the project, and should not travel with a file that gets shared.
 */

export type ShortcutId =
  | 'playPause'
  | 'stop'
  | 'goToStart'
  | 'goToEnd'
  | 'toggleLoop'
  | 'toolSelect'
  | 'toolDelete'
  | 'duplicate'
  | 'deleteSelection'
  | 'undo'
  | 'redo'

export interface ShortcutSpec {
  id: ShortcutId
  label: string
  group: 'Transport' | 'Tools' | 'Editing'
  /** Shown under the label in the settings list where the key alone isn't obvious. */
  hint?: string
  defaultKey: string
}

export const SHORTCUTS: readonly ShortcutSpec[] = [
  { id: 'playPause', label: 'Play / pause', group: 'Transport', defaultKey: 'Space' },
  { id: 'stop', label: 'Stop', group: 'Transport', defaultKey: 'Escape' },
  {
    id: 'goToStart',
    label: 'Go to start',
    group: 'Transport',
    hint: 'Jump the playhead to bar 1',
    defaultKey: 'Home',
  },
  {
    id: 'goToEnd',
    label: 'Go to end',
    group: 'Transport',
    hint: 'Jump the playhead past the last track',
    defaultKey: 'End',
  },
  { id: 'toggleLoop', label: 'Toggle loop', group: 'Transport', defaultKey: 'L' },

  {
    id: 'toolSelect',
    label: 'Select tool',
    group: 'Tools',
    hint: 'Click to select, drag to move and resize',
    defaultKey: 'V',
  },
  {
    id: 'toolDelete',
    label: 'Delete tool',
    group: 'Tools',
    hint: 'Click anything to remove it',
    defaultKey: 'C',
  },

  { id: 'duplicate', label: 'Duplicate track', group: 'Editing', defaultKey: 'Ctrl+D' },
  {
    id: 'deleteSelection',
    label: 'Delete selection',
    group: 'Editing',
    defaultKey: 'Delete',
  },
  { id: 'undo', label: 'Undo', group: 'Editing', defaultKey: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', group: 'Editing', defaultKey: 'Ctrl+Shift+Z' },
]

export type Bindings = Record<ShortcutId, string>

const STORAGE_KEY = 'dreamstudio.shortcuts'

function defaults(): Bindings {
  return Object.fromEntries(SHORTCUTS.map((spec) => [spec.id, spec.defaultKey])) as Bindings
}

/**
 * The normalised name of a key combination.
 *
 * `event.code` is used for Space because `event.key` for it is a literal space, which
 * is invisible in a settings list and impossible to compare by eye. Everything else
 * uses `event.key` so the binding follows the user's keyboard layout rather than the
 * physical key position.
 */
export function keyOf(event: KeyboardEvent): string {
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')

  const key = event.code === 'Space' ? 'Space' : event.key
  parts.push(key.length === 1 ? key.toUpperCase() : key)
  return parts.join('+')
}

// A tiny store rather than context: the keyboard handler and the settings panel are on
// opposite sides of the tree, and threading a provider between them buys nothing.
let current: Bindings = load()
const listeners = new Set<() => void>()

function load(): Bindings {
  const base = defaults()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return base

    const stored = JSON.parse(raw) as Partial<Bindings>
    for (const spec of SHORTCUTS) {
      const key = stored[spec.id]
      if (typeof key === 'string' && key.length > 0) base[spec.id] = key
    }
  } catch {
    // Corrupt or unreadable storage falls back to the defaults rather than breaking
    // every keyboard shortcut in the app.
  }
  return base
}

function publish(next: Bindings): void {
  current = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Saving is best-effort; the session still works with the in-memory bindings.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getBindings(): Bindings {
  return current
}

/** The shortcut a key combination triggers, or null if it isn't bound. */
export function shortcutFor(event: KeyboardEvent): ShortcutId | null {
  const pressed = keyOf(event)
  for (const spec of SHORTCUTS) {
    if (current[spec.id] === pressed) return spec.id
  }
  return null
}

export function useShortcuts(): {
  bindings: Bindings
  /** Assigning a key already in use clears it from the other action, so the list can
   *  never contain two actions racing for one key. */
  rebind: (id: ShortcutId, key: string) => void
  resetAll: () => void
} {
  const bindings = useSyncExternalStore(subscribe, getBindings, getBindings)

  const rebind = useCallback((id: ShortcutId, key: string) => {
    const next = { ...current }
    for (const spec of SHORTCUTS) {
      if (spec.id !== id && next[spec.id] === key) next[spec.id] = ''
    }
    next[id] = key
    publish(next)
  }, [])

  const resetAll = useCallback(() => publish(defaults()), [])

  return { bindings, rebind, resetAll }
}
