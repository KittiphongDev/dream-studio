import { pitchClassName, ticksPerBar, ticksPerBeat, type Song } from '@shared/song'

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

export interface TransportProps {
  song: Song
  transport: TransportState
}

export function Transport({ song, transport }: TransportProps): React.JSX.Element {
  const { playing, positionTicks, toggle, stop } = transport

  return (
    <div className={styles.transport}>
      <div className={styles.buttons}>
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
        <span className={`${styles.value} ${playing ? styles.playing : ''}`}>
          {formatCounter(positionTicks, song)}
        </span>
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Tempo</span>
        <span className={styles.value}>{song.tempo.toFixed(2)}</span>
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Signature</span>
        <span className={`${styles.value} ${styles.dim}`}>
          {song.timeSignature[0]} / {song.timeSignature[1]}
        </span>
      </div>

      <div className={styles.readout}>
        <span className={styles.label}>Key</span>
        <span className={`${styles.value} ${styles.dim}`}>
          {pitchClassName(song.key.root)} {song.key.scale}
        </span>
      </div>
    </div>
  )
}
