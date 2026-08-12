import { useEffect, useRef, useState } from 'react'

import { PRESETS, type PresetSpec } from '@shared/instruments'

import { edits } from '../state/edits'
import { Icon, trackColor } from '../ui/Icon'
import styles from './Browser.module.css'

/**
 * The instrument browser.
 *
 * Two ways in, because both are natural and people reach for whichever they expect:
 * click an instrument to add a new track for it, or drag it onto an existing track to
 * change that track's sound.
 *
 * The drag is hand-rolled rather than HTML5 drag-and-drop: the native API cannot
 * render a live custom preview without a canvas hack, and its drop targets are awkward
 * to combine with the clip drags already running on the same lanes.
 */

const ROLE_LABELS: Record<string, string> = {
  drums: 'Drums',
  bass: 'Bass',
  chords: 'Keys & guitars',
  lead: 'Leads & melody',
  pad: 'Pads & strings',
  fx: 'Effects',
  vocal: 'Vocal',
}

interface DragState {
  preset: PresetSpec
  x: number
  y: number
}

export function Browser(): React.JSX.Element {
  const [drag, setDrag] = useState<DragState | null>(null)
  const dragRef = useRef<DragState | null>(null)

  useEffect(() => {
    dragRef.current = drag
  }, [drag])

  useEffect(() => {
    function move(event: PointerEvent): void {
      if (!dragRef.current) return
      setDrag((current) => (current ? { ...current, x: event.clientX, y: event.clientY } : null))
    }

    function up(event: PointerEvent): void {
      const current = dragRef.current
      if (!current) return
      setDrag(null)

      // A track header or its lane both count as a drop on that track.
      const target = document.elementFromPoint(event.clientX, event.clientY)
      const trackId = target?.closest<HTMLElement>('[data-track-id]')?.dataset.trackId
      if (trackId) {
        void edits.updateTrack({ trackId, preset: current.preset.id })
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [])

  const groups = new Map<string, PresetSpec[]>()
  for (const preset of PRESETS) {
    groups.set(preset.role, [...(groups.get(preset.role) ?? []), preset])
  }

  return (
    <aside className={styles.browser}>
      <div className={styles.head}>Instruments</div>

      <div className={styles.body}>
        <p className={styles.hint}>Click to add a track · drag onto a track to change its sound</p>

        {[...groups].map(([role, presets]) => (
          <div key={role}>
            <div className={styles.group}>{ROLE_LABELS[role] ?? role}</div>
            {presets.map((preset, index) => (
              <button
                key={preset.id}
                type="button"
                className={styles.item}
                title={preset.description}
                onClick={() => void edits.addTrack(preset.name, preset.role, preset.id)}
                onPointerDown={(event) => {
                  if (event.button !== 0) return
                  setDrag({ preset, x: event.clientX, y: event.clientY })
                }}
              >
                <Icon name={preset.id} size={13} color={trackColor(index)} />
                <span className={styles.itemName}>{preset.name}</span>
              </button>
            ))}
          </div>
        ))}
      </div>

      {drag && (
        <div className={styles.ghost} style={{ left: drag.x, top: drag.y }}>
          <Icon name={drag.preset.id} size={12} />
          {drag.preset.name}
        </div>
      )}
    </aside>
  )
}
