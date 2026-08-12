import { useCallback, useEffect, useMemo, useRef } from 'react'

import { isMidiTrack, type Song, type Track } from '@shared/song'

import { edits } from '../state/edits'
import { rafThrottle } from '../state/gesture'
import { Icon, trackColor } from '../ui/Icon'
import styles from './Mixer.module.css'

/** Faders run from silence to a little above unity, the usual console range. */
const MIN_DB = -60
const MAX_DB = 6

const dbToRatio = (db: number): number => (db - MIN_DB) / (MAX_DB - MIN_DB)
const ratioToDb = (ratio: number): number =>
  Math.round((MIN_DB + Math.max(0, Math.min(1, ratio)) * (MAX_DB - MIN_DB)) * 10) / 10

/**
 * The mixer.
 *
 * Faders and pan knobs are dragged rather than typed, so they need pointer capture:
 * without it a fast drag that leaves the element mid-gesture would silently stop
 * tracking. Every change goes through the same validated mutation the AI uses.
 */
export function Mixer({ song }: { song: Song }): React.JSX.Element {
  return (
    <div className={styles.mixer}>
      {song.tracks.map((track) => (
        <Strip key={track.id} track={track} />
      ))}
      <MasterStrip volume={song.master.volume} />
    </div>
  )
}

function Strip({ track }: { track: Track }): React.JSX.Element {
  const color = trackColor(track.color)
  const preset = isMidiTrack(track) ? track.instrument.preset : 'recorded'

  // Throttled to the frame rate: each update clones and revalidates the whole song
  // document in the main process, and a mouse reports faster than the screen redraws.
  const setVolume = useMemo(
    () => rafThrottle((db: number) => void edits.updateTrack({ trackId: track.id, volume: db })),
    [track.id],
  )

  const setPan = useMemo(
    () => rafThrottle((pan: number) => void edits.updateTrack({ trackId: track.id, pan })),
    [track.id],
  )

  const transpose = useCallback(
    (semitones: number) => {
      const next = Math.max(-48, Math.min(48, track.transpose + semitones))
      if (next !== track.transpose) void edits.updateTrack({ trackId: track.id, transpose: next })
    },
    [track.id, track.transpose],
  )

  return (
    <div className={styles.strip} style={{ ['--strip-color' as string]: color }}>
      <div className={styles.name} title={track.name}>
        <Icon name={preset} size={12} color={color} />
        <span className={styles.nameText}>{track.name}</span>
      </div>

      <Knob value={track.pan} onChange={setPan} label={`Pan ${track.name}`} />

      <div
        className={styles.pitch}
        title={`Pitch ${track.name} — semitones, applied to everything on the track`}
      >
        <button type="button" onClick={() => transpose(-1)} aria-label={`${track.name} down a semitone`}>
          −
        </button>
        <span className={track.transpose === 0 ? '' : styles.pitchActive}>
          {track.transpose > 0 ? `+${track.transpose}` : track.transpose}
        </span>
        <button type="button" onClick={() => transpose(1)} aria-label={`${track.name} up a semitone`}>
          +
        </button>
      </div>

      <Fader db={track.volume} onChange={setVolume} label={`Volume ${track.name}`} />
      <div className={styles.readout}>{track.volume.toFixed(1)}</div>

      <div className={styles.buttons}>
        <button
          type="button"
          className={`${styles.toggle} ${track.mute ? styles.mute : ''}`}
          title={`Mute ${track.name}`}
          onClick={() =>
            void edits.updateTrack({
              trackId: track.id,
              mute: !track.mute,
              ...(track.mute ? {} : { solo: false }),
            })
          }
        >
          M
        </button>
        <button
          type="button"
          className={`${styles.toggle} ${track.solo ? styles.solo : ''}`}
          title={`Solo ${track.name}`}
          onClick={() =>
            void edits.updateTrack({
              trackId: track.id,
              solo: !track.solo,
              ...(track.solo ? {} : { mute: false }),
            })
          }
        >
          S
        </button>
      </div>
    </div>
  )
}

/** The master fader is display-only until the tool layer exposes master volume. */
function MasterStrip({ volume }: { volume: number }): React.JSX.Element {
  return (
    <div className={`${styles.strip} ${styles.master}`}>
      <div className={styles.name}>
        <span className={styles.nameText}>Master</span>
      </div>
      <div className={styles.knob} style={{ ['--rotation' as string]: '0deg' }} />
      <div className={styles.fader}>
        <div className={styles.faderFill} style={{ height: `${dbToRatio(volume) * 100}%` }} />
        <div className={styles.faderCap} style={{ bottom: `calc(${dbToRatio(volume) * 100}% - 2px)` }} />
      </div>
      <div className={styles.readout}>{volume.toFixed(1)}</div>
    </div>
  )
}

function Fader({
  db,
  onChange,
  label,
}: {
  db: number
  onChange: (db: number) => void
  label: string
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const ratio = dbToRatio(db)

  const applyFromPointer = useCallback(
    (clientY: number) => {
      const element = ref.current
      if (!element) return
      const bounds = element.getBoundingClientRect()
      onChange(ratioToDb(1 - (clientY - bounds.top) / bounds.height))
    },
    [onChange],
  )

  return (
    <div
      ref={ref}
      className={styles.fader}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={MIN_DB}
      aria-valuemax={MAX_DB}
      aria-valuenow={db}
      onPointerDown={(event) => {
        applyFromPointer(event.clientY)
        // Capture keeps the drag tracking when the pointer leaves the strip. Guarded
        // and applied second: a synthetic pointer has no real pointer to capture and
        // throws, which would otherwise swallow the click entirely.
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Not capturable — the fader still works, it just stops tracking off-strip.
        }
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          applyFromPointer(event.clientY)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') onChange(Math.min(MAX_DB, db + 1))
        if (event.key === 'ArrowDown') onChange(Math.max(MIN_DB, db - 1))
      }}
    >
      <div className={styles.faderFill} style={{ height: `${ratio * 100}%` }} />
      <div className={styles.faderCap} style={{ bottom: `calc(${ratio * 100}% - 2px)` }} />
    </div>
  )
}

function Knob({
  value,
  onChange,
  label,
}: {
  value: number
  onChange: (value: number) => void
  label: string
}): React.JSX.Element {
  const dragging = useRef<{ startX: number; startValue: number } | null>(null)

  // Pointer moves are tracked on the window so a fast drag can't outrun the knob.
  useEffect(() => {
    function move(event: PointerEvent): void {
      const drag = dragging.current
      if (!drag) return
      const next = drag.startValue + (event.clientX - drag.startX) / 100
      onChange(Math.round(Math.max(-1, Math.min(1, next)) * 100) / 100)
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
  }, [onChange])

  return (
    <div
      className={styles.knob}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={-1}
      aria-valuemax={1}
      aria-valuenow={value}
      title={`${label} — double-click to centre`}
      style={{ ['--rotation' as string]: `${value * 140}deg` }}
      onPointerDown={(event) => {
        dragging.current = { startX: event.clientX, startValue: value }
      }}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') onChange(Math.min(1, Math.round((value + 0.1) * 100) / 100))
        if (event.key === 'ArrowLeft') onChange(Math.max(-1, Math.round((value - 0.1) * 100) / 100))
      }}
    />
  )
}
