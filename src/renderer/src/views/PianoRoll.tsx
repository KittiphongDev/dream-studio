import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  PPQ,
  isMidiTrack,
  midiToPitch,
  resolveClipNotes,
  ticksPerBar,
  type MidiClip,
  type MidiTrack,
  type Note,
  type Song,
} from '@shared/song'

import { edits } from '../state/edits'
import { trackColor } from '../ui/Icon'
import type { ToolMode } from './Arrangement'
import styles from './PianoRoll.module.css'

/** Semitones that are black keys, as offsets within an octave from C. */
const BLACK_KEYS = new Set([1, 3, 6, 8, 10])

/** Grid divisions, in ticks. A bar is four of the quarter-note value. */
const DIVISIONS = [
  { label: '1/4', ticks: PPQ },
  { label: '1/8', ticks: PPQ / 2 },
  { label: '1/16', ticks: PPQ / 4 },
  { label: '1/32', ticks: PPQ / 8 },
] as const

/** Rows drawn either side of the clip's own range, so there is room to add notes. */
const PADDING_SEMITONES = 6
const ROW_HEIGHT = 12

type Drag =
  | { kind: 'move'; index: number; grabTicks: number; grabPitch: number }
  | { kind: 'resize'; index: number }

export interface PianoRollProps {
  song: Song
  selectedClipId: string | null
  /** Shared with the arrangement, so the armed tool means the same thing everywhere. */
  tool: ToolMode
}

/**
 * The piano roll.
 *
 * Notes are drawn, dragged, resized and deleted here — this is where music actually
 * gets written by hand rather than by prompt.
 *
 * Edits are applied to a local copy while a gesture is in progress and committed once
 * on pointer-up. That keeps dragging smooth, and makes one gesture one undo step
 * instead of a hundred.
 */
export function PianoRoll({ song, selectedClipId, tool }: PianoRollProps): React.JSX.Element {
  const found = findClip(song, selectedClipId)
  const [division, setDivision] = useState<number>(PPQ / 4)
  const [selected, setSelected] = useState<number | null>(null)

  /** Notes being dragged. Null means "use the document". */
  const [draft, setDraft] = useState<Note[] | null>(null)
  const drag = useRef<Drag | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)

  const committed = useMemo(
    () => (found ? resolveClipNotes(found.clip, song.patterns) : []),
    [found, song.patterns],
  )
  const notes = draft ?? committed

  const patternId = found?.clip.patternId ?? null
  const lengthTicks = found?.clip.lengthTicks ?? 0

  const range = useMemo(() => pitchRange(committed), [committed])

  /** Convert a pointer position into a tick and a pitch. */
  const locate = useCallback(
    (clientX: number, clientY: number): { ticks: number; pitch: number } | null => {
      const element = gridRef.current
      if (!element || lengthTicks === 0) return null

      const bounds = element.getBoundingClientRect()
      const ratio = (clientX - bounds.left) / bounds.width
      const row = Math.floor((clientY - bounds.top) / ROW_HEIGHT)

      return {
        ticks: Math.max(0, Math.min(lengthTicks, ratio * lengthTicks)),
        pitch: range.high - row,
      }
    },
    [lengthTicks, range.high],
  )

  const snap = useCallback(
    (ticks: number) => Math.round(ticks / division) * division,
    [division],
  )

  // Dragging is tracked on the window so a fast gesture that leaves the grid keeps
  // working, and so releasing outside the app still commits.
  useEffect(() => {
    if (!patternId) return undefined

    function move(event: PointerEvent): void {
      const current = drag.current
      if (!current) return

      const at = locate(event.clientX, event.clientY)
      if (!at) return

      setDraft((previous) => {
        const working = [...(previous ?? committed)]
        const note = working[current.index]
        if (!note) return previous

        if (current.kind === 'move') {
          const start = Math.max(
            0,
            Math.min(lengthTicks - note.duration, snap(at.ticks - current.grabTicks)),
          )
          const pitch = Math.max(0, Math.min(127, at.pitch + current.grabPitch))
          working[current.index] = { ...note, start, pitch }
        } else {
          // A note shorter than one grid division is unplayable and invisible.
          const duration = Math.max(division, snap(at.ticks - note.start))
          working[current.index] = {
            ...note,
            duration: Math.min(duration, lengthTicks - note.start),
          }
        }
        return working
      })
    }

    function up(): void {
      if (!drag.current) return
      drag.current = null

      // Commit whatever the drag produced as a single edit.
      setDraft((previous) => {
        if (previous && patternId) void edits.setPatternNotes(patternId, previous)
        return null
      })
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [patternId, committed, lengthTicks, locate, snap, division])

  // Delete removes the selected note. Ignored while typing.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      if (selected === null || !patternId) return

      event.preventDefault()
      void edits.setPatternNotes(
        patternId,
        committed.filter((_, index) => index !== selected),
      )
      setSelected(null)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected, patternId, committed])

  if (!found) {
    return (
      <div className={styles.roll}>
        <p className={styles.empty}>
          <strong>No track selected</strong>
          Click a track in the arrangement, or double-click an empty instrument line to
          make one.
        </p>
      </div>
    )
  }

  if (!patternId) {
    return (
      <div className={styles.roll}>
        <p className={styles.empty}>
          <strong>{found.track.name}</strong>
          This clip holds its own notes and can&apos;t be edited here yet.
        </p>
      </div>
    )
  }

  const rows = range.high - range.low + 1
  const height = rows * ROW_HEIGHT
  const beats = Math.max(1, Math.round(lengthTicks / (ticksPerBar(song.timeSignature) / 4)))
  const color = trackColor(found.track.color)

  /** Clicking empty grid writes a note there — unless the delete tool is armed, when
   *  clicking empty space should do nothing rather than create something to remove. */
  function addNoteAt(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || tool === 'delete') return
    const at = locate(event.clientX, event.clientY)
    if (!at || !patternId) return

    const start = Math.max(0, Math.min(lengthTicks - division, snap(at.ticks)))
    void edits.setPatternNotes(patternId, [
      ...committed,
      { start, pitch: at.pitch, duration: division, velocity: 0.8 },
    ])
  }

  return (
    <div className={styles.roll}>
      <div className={styles.toolbar}>
        <span className={styles.hint}>
          {tool === 'delete'
            ? 'Delete tool — click a note to remove it'
            : 'Click to add · drag to move · drag the right edge to resize · Delete to remove'}
        </span>
        <label className={styles.grid}>
          Grid
          <select
            value={division}
            onChange={(event) => setDivision(Number(event.target.value))}
          >
            {DIVISIONS.map((option) => (
              <option key={option.label} value={option.ticks}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={styles.body}>
        <div className={styles.keys} style={{ height }}>
          {Array.from({ length: rows }, (_, index) => {
            const pitch = range.high - index
            const black = BLACK_KEYS.has(((pitch % 12) + 12) % 12)
            return (
              <div
                key={pitch}
                className={`${styles.key} ${black ? styles.black : styles.white}`}
                style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
              >
                {!black && pitch % 12 === 0 ? midiToPitch(pitch) : ''}
              </div>
            )
          })}
        </div>

        <div
          ref={gridRef}
          className={styles.lane}
          data-piano-roll=""
          style={{ height }}
          onPointerDown={addNoteAt}
        >
          {Array.from({ length: rows }, (_, index) => {
            const pitch = range.high - index
            const black = BLACK_KEYS.has(((pitch % 12) + 12) % 12)
            return (
              <div
                key={pitch}
                className={`${styles.row} ${black ? styles.blackRow : ''}`}
                style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
              />
            )
          })}

          {Array.from({ length: beats + 1 }, (_, beat) => (
            <div
              key={beat}
              className={`${styles.beat} ${beat % 4 === 0 ? styles.bar : ''}`}
              style={{ left: `${(beat / beats) * 100}%` }}
            />
          ))}

          {notes.map((note, index) => (
            <div
              key={index}
              className={`${styles.note} ${selected === index ? styles.selectedNote : ''}`}
              style={{
                left: `${(note.start / lengthTicks) * 100}%`,
                width: `${Math.max(0.6, (note.duration / lengthTicks) * 100)}%`,
                top: (range.high - note.pitch) * ROW_HEIGHT + 1,
                height: ROW_HEIGHT - 2,
                background: color,
                opacity: 0.5 + note.velocity * 0.5,
              }}
              title={`${midiToPitch(note.pitch)} · velocity ${note.velocity.toFixed(2)}`}
              onPointerDown={(event) => {
                // Stop the grid underneath from also adding a note.
                event.stopPropagation()
                if (event.button !== 0) return

                if (tool === 'delete') {
                  void edits.setPatternNotes(
                    patternId,
                    committed.filter((_, candidate) => candidate !== index),
                  )
                  setSelected(null)
                  return
                }

                setSelected(index)

                const at = locate(event.clientX, event.clientY)
                if (!at) return

                const bounds = event.currentTarget.getBoundingClientRect()
                // The right eighth of a note is its resize handle, floored so short
                // notes still have somewhere to grab.
                const handle = Math.max(4, bounds.width * 0.25)
                drag.current =
                  event.clientX > bounds.right - handle
                    ? { kind: 'resize', index }
                    : {
                        kind: 'move',
                        index,
                        grabTicks: at.ticks - note.start,
                        grabPitch: note.pitch - at.pitch,
                      }
              }}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

/** The pitch span to draw, padded so there is empty room to write into. */
function pitchRange(notes: readonly Note[]): { low: number; high: number } {
  if (notes.length === 0) {
    // An empty clip opens around middle C rather than at MIDI 0.
    return { low: 48, high: 72 }
  }

  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const note of notes) {
    if (note.pitch < low) low = note.pitch
    if (note.pitch > high) high = note.pitch
  }

  return {
    low: Math.max(0, low - PADDING_SEMITONES),
    high: Math.min(127, high + PADDING_SEMITONES),
  }
}

/** Only MIDI clips have notes to draw; an audio clip is not something this view shows. */
function findClip(song: Song, clipId: string | null): { clip: MidiClip; track: MidiTrack } | null {
  if (!clipId) return null

  for (const track of song.tracks) {
    if (!isMidiTrack(track)) continue
    const clip = track.clips.find((candidate) => candidate.id === clipId)
    if (clip) return { clip, track }
  }
  return null
}
