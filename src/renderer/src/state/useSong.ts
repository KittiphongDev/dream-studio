import { useEffect, useState } from 'react'

import type { SongSnapshot } from '@shared/ipc'

/**
 * Subscribe to the song document.
 *
 * The main process owns the document; this hook is a read-only mirror of it. To
 * change the song, call a mutation over IPC and wait for the update to arrive back
 * here — never edit the returned object. That one rule is what keeps the AI, MCP
 * clients and the UI from ever holding divergent copies of the song.
 *
 * Returns null until the first snapshot arrives, which is a single frame in practice.
 */
export function useSong(): SongSnapshot | null {
  const [snapshot, setSnapshot] = useState<SongSnapshot | null>(null)

  useEffect(() => {
    let active = true

    void window.dreamstudio.song.get().then((initial) => {
      // A change event can beat the initial fetch; ignore the stale answer if so.
      if (active) setSnapshot((current) => current ?? initial)
    })

    const unsubscribe = window.dreamstudio.song.onChange(setSnapshot)

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  return snapshot
}
