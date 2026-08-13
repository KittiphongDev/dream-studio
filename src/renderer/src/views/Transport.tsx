import { useEffect, useRef, useState } from 'react'

import { pitchClassName, songLengthTicks, ticksPerBar, ticksPerBeat, type Song } from '@shared/song'

import { edits } from '../state/edits'
import type { Transport as TransportState } from '../state/useTransport'
import styles from './Transport.module.css'

/**
 * Bar, beat and tick, zero-padded so the readout keeps a constant width.
 *
 * Formatted here rather than with `formatPosition` from shared: that helper produces
 * the compact `3:2:240` form used at the tool boundary, while a transport display
 * wants fixed-width fields that don't reflow as the playhead moves.
 */
function formatCounter(ticks: number, song: Song): string {
  const perBar = ticksPerBar(song.timeSignature)
  const perBeat = ticksPerBeat(song.timeSignature)

  const bar = Math.floor(ticks / perBar)
  const withinBar = ticks - bar * perBar
  const beat = Math.floor(withinBar / perBeat)
  const rest = Math.floor(withinBar - beat * perBeat)

  return `${String(bar + 1).padStart(3, '0')} : ${beat + 1} : ${String(rest).padStart(3, '0')}`
}

/**
 * Tempo is dragged vertically and typed into, the way a DAW readout behaves.
 *
 * The committed value goes through the document, so it is validated, undoable, and
 * visible to the assistant — a local number here would drift from the song.
 */
function Tempo({ tempo }: { tempo: number }): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const dragging = useRef<{ startY: number; startTempo: number } | null>(null)

  useEffect(() => {
    function move(event: PointerEvent): void {
      const drag = dragging.current
      if (!drag) return
      // Up is faster, which is the direction every DAW uses.
      const next = drag.startTempo + Math.round((drag.startY - event.clientY) / 2)
      void edits.setTempo(Math.max(20, Math.min(300, next)))
    }
    function up(): void {
      dragging.current = null
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [])

  function commit(): void {
    const parsed = Number(draft)
    setDraft(null)
    if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 300) {
      void edits.setTempo(parsed)
    }
  }

  if (draft !== null) {
    return (
      <input
        className={`${styles.value} ${styles.tempoInput}`}
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
          if (event.key === 'Escape') setDraft(null)
        }}
      />
    )
  }

  return (
    <span
      className={`${styles.value} ${styles.tempo}`}
      role="button"
      tabIndex={0}
      title="Drag up or down to change, double-click to type"
      onPointerDown={(event) => {
        dragging.current = { startY: event.clientY, startTempo: tempo }
      }}
      onDoubleClick={() => setDraft(String(Math.round(tempo)))}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') void edits.setTempo(Math.min(300, tempo + 1))
        if (event.key === 'ArrowDown') void edits.setTempo(Math.max(20, tempo - 1))
        if (event.key === 'Enter') setDraft(String(Math.round(tempo)))
      }}
    >
      {tempo.toFixed(2)}
    </span>
  )
}

const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** Mirrors `scaleNameSchema`; changing the key here is what pitch correction and the
 *  chord tools both follow. */
const SCALE_NAMES = [
  'major',
  'minor',
  'harmonicMinor',
  'melodicMinor',
  'dorian',
  'phrygian',
  'lydian',
  'mixolydian',
  'locrian',
  'majorPentatonic',
  'minorPentatonic',
  'blues',
  'chromatic',
]

export interface TransportProps {
  song: Song
  transport: TransportState
}

/**
 * The bar:beat:tick readout.
 *
 * Its own component, subscribing to the transport directly, so sixty updates a second
 * repaint one `<span>` instead of re-rendering the whole application — which would
 * starve the audio scheduler sharing this thread.
 */
function PositionReadout({
  song,
  transport,
  playing,
}: {
  song: Song
  transport: TransportState
  playing: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const write = (ticks: number): void => {
      const element = ref.current
      if (element) element.textContent = formatCounter(ticks, song)
    }
    write(transport.getPosition())
    return transport.subscribePosition(write)
  }, [transport, song])

  return (
    <span ref={ref} className={`${styles.value} ${playing ? styles.playing : ''}`}>
      {formatCounter(transport.getPosition(), song)}
    </span>
  )
}

export function Transport({ song, transport }: TransportProps): React.JSX.Element {
  const { playing, toggle, stop } = transport


  return (
    <div className={styles.transport}>
      <div className={styles.buttons}>
        {/* Jumping to the ends of the song. Placed before play, as on a transport bar
            and every media control anyone has used. */}
        <button
          type="button"
          className={styles.button}
          onClick={() => transport.seek(0)}
          aria-label="Go to start"
          title="Go to start"
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2 1h1.6v10H2zM11 1v10L4.4 6z" />
          </svg>
        </button>

        <button
          type="button"
          className={styles.button}
          onClick={() => transport.seek(songLengthTicks(song))}
          aria-label="Go to end"
          title="Go to end"
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M8.4 1H10v10H8.4zM1 1v10l6.6-5z" />
          </svg>
        </button>

        <div className={styles.divider} />

        <button
          type="button"
          className={`${styles.button} ${playing ? styles.active : ''}`}
          onClick={() => void toggle()}
          aria-label={playing ? 'Pause' : 'Play'}
          title={playing ? 'Pause (space)' : 'Play (space)'}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            {playing ? <path d="M2 1h3v10H2zM7 1h3v10H7z" /> : <path d="M2 1l8 5-8 5z" />}
          </svg>
        </button>

        <button type="button" className={styles.button} onClick={stop} aria-label="Stop" title="Stop">
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <rect x="2" y="2" width="8" height="8" />
          </svg>
        </button>

        <button
          type="button"
          className={`${styles.button} ${transport.looping ? styles.active : ''}`}
          onClick={() => transport.setLooping(!transport.looping)}
          aria-pressed={transport.looping}
          aria-label="Loop"
          title={transport.looping ? 'Looping — click to play through once' : 'Loop the song'}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor">
            <path d="M2 5.5a3 3 0 0 1 3-3h4M10 6.5a3 3 0 0 1-3 3H3" />
            <path d="M8 1l1.6 1.5L8 4M4 8L2.4 9.5 4 11" fill="currentColor" stroke="none" />
          </svg>
        </button>

        <button
          type="button"
          className={`${styles.button} ${styles.record}`}
          aria-label="Record"
          title="Record — arrives with the recording milestone"
          disabled
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r="4" />
          </svg>
        </button>
      </div>

      <div className={styles.divider} />

      <div className={styles.readout}>
        <span className={styles.label}>Position</span>
        <PositionReadout song={song} transport={transport} playing={playing} />
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Tempo</span>
        <Tempo tempo={song.tempo} />
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Signature</span>
        <select
          className={`${styles.value} ${styles.dim} ${styles.select}`}
          value={`${song.timeSignature[0]}/${song.timeSignature[1]}`}
          onChange={(event) => {
            const [beats, unit] = event.target.value.split('/').map(Number)
            void edits.setSong({ timeSignature: [beats, unit] })
          }}
        >
          {['4/4', '3/4', '6/8', '5/4', '7/8', '2/4', '12/8'].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Key</span>
        <div className={styles.keyGroup}>
          <select
            className={`${styles.value} ${styles.dim} ${styles.select}`}
            value={pitchClassName(song.key.root)}
            onChange={(event) =>
              void edits.setSong({ key: { root: event.target.value, scale: song.key.scale } })
            }
          >
            {PITCH_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            className={`${styles.value} ${styles.dim} ${styles.select}`}
            value={song.key.scale}
            onChange={(event) =>
              void edits.setSong({
                key: { root: pitchClassName(song.key.root), scale: event.target.value },
              })
            }
          >
            {SCALE_NAMES.map((scale) => (
              <option key={scale} value={scale}>
                {scale}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  )
}
