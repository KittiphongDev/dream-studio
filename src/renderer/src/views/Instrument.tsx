import { PRESETS, getPreset, resolveParams } from '@shared/instruments'
import { isMidiTrack, type Effect, type Song, type Track } from '@shared/song'

import { edits } from '../state/edits'
import { Icon, trackColor } from '../ui/Icon'
import styles from './Instrument.module.css'

/**
 * Instrument and effects editor.
 *
 * Every control is generated from the catalogue in `shared/instruments`, so adding a
 * preset there gives it a working editor with no UI work — the ranges, units and
 * labels the AI reads are the same ones drawn here.
 */

/** Sensible starting points for each effect, so adding one is immediately audible. */
const EFFECT_DEFAULTS: Record<Effect['type'], Effect> = {
  reverb: { type: 'reverb', wet: 0.3, decay: 2.5, preDelay: 0.02 },
  delay: { type: 'delay', wet: 0.25, delayTicks: 240, feedback: 0.35 },
  chorus: { type: 'chorus', wet: 0.4, frequency: 1.5, depth: 0.6 },
  distortion: { type: 'distortion', wet: 0.5, amount: 0.3 },
  filter: { type: 'filter', filterType: 'lowpass', frequency: 4000, resonance: 1 },
  compressor: { type: 'compressor', threshold: -18, ratio: 4, attack: 0.01, release: 0.15 },
  fade: { type: 'fade', fadeIn: 2, fadeOut: 4 },
}

/** Ranges for effect parameters, mirroring the schema's own bounds. */
const EFFECT_RANGES: Record<string, { min: number; max: number; step: number; unit?: string }> = {
  wet: { min: 0, max: 1, step: 0.01 },
  decay: { min: 0.1, max: 30, step: 0.1, unit: 's' },
  preDelay: { min: 0, max: 1, step: 0.005, unit: 's' },
  delayTicks: { min: 30, max: 3840, step: 30, unit: 'ticks' },
  feedback: { min: 0, max: 0.95, step: 0.01 },
  frequency: { min: 20, max: 20000, step: 10, unit: 'Hz' },
  depth: { min: 0, max: 1, step: 0.01 },
  amount: { min: 0, max: 1, step: 0.01 },
  resonance: { min: 0, max: 20, step: 0.1 },
  threshold: { min: -60, max: 0, step: 1, unit: 'dB' },
  ratio: { min: 1, max: 20, step: 0.5 },
  attack: { min: 0, max: 1, step: 0.005, unit: 's' },
  release: { min: 0, max: 1, step: 0.005, unit: 's' },
  fadeIn: { min: 0, max: 60, step: 0.5, unit: 's' },
  fadeOut: { min: 0, max: 60, step: 0.5, unit: 's' },
}

export interface InstrumentProps {
  song: Song
  selectedTrackId: string | null
}

export function Instrument({ song, selectedTrackId }: InstrumentProps): React.JSX.Element {
  const track = song.tracks.find((candidate) => candidate.id === selectedTrackId) ?? song.tracks[0]

  if (!track) {
    return (
      <div className={styles.panel}>
        <p className={styles.empty}>
          <strong>No track</strong>
          Add a track to choose an instrument for it.
        </p>
      </div>
    )
  }

  if (!isMidiTrack(track)) {
    return (
      <div className={styles.panel}>
        <p className={styles.empty}>
          <strong>{track.name}</strong>
          Audio tracks play a recording rather than an instrument.
        </p>
      </div>
    )
  }

  return <MidiInstrument track={track} />
}

function MidiInstrument({ track }: { track: Track & { kind: 'midi' } }): React.JSX.Element {
  const preset = getPreset(track.instrument.preset)
  const values = resolveParams(track.instrument.preset, track.instrument.params)
  const color = trackColor(track.color)

  /** Presets grouped by role, so the list reads like an instrument cabinet. */
  const groups = new Map<string, typeof PRESETS>()
  for (const candidate of PRESETS) {
    const existing = groups.get(candidate.role) ?? []
    groups.set(candidate.role, [...existing, candidate] as typeof PRESETS)
  }

  return (
    <div className={styles.panel}>
      <div className={styles.sidebar}>
        {[...groups].map(([role, items]) => (
          <div key={role}>
            <div className={styles.groupLabel}>{ROLE_LABELS[role] ?? role}</div>
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`${styles.preset} ${
                  item.id === track.instrument.preset ? styles.current : ''
                }`}
                title={item.description}
                onClick={() => void edits.updateTrack({ trackId: track.id, preset: item.id })}
              >
                <Icon name={item.id} size={13} color={color} />
                {item.name}
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className={styles.body}>
        <div className={styles.heading}>
          <Icon name={track.instrument.preset} size={15} color={color} />
          <h3>{preset?.name ?? track.instrument.preset}</h3>
        </div>
        <p className={styles.description}>{preset?.description}</p>

        <div className={styles.params}>
          {preset &&
            Object.entries(preset.params).map(([key, spec]) => (
              <label key={key} className={styles.param}>
                <span className={styles.paramLabel}>
                  {spec.label}
                  <span className={styles.paramValue}>
                    {format(values[key])}
                    {spec.unit ? ` ${spec.unit}` : ''}
                  </span>
                </span>
                <input
                  type="range"
                  className={styles.slider}
                  min={spec.min}
                  max={spec.max}
                  step={(spec.max - spec.min) / 200}
                  value={values[key]}
                  onChange={(event) =>
                    void edits.updateTrack({
                      trackId: track.id,
                      params: { ...track.instrument.params, [key]: Number(event.target.value) },
                    })
                  }
                />
              </label>
            ))}
        </div>

        <div className={styles.effects}>
          <div className={styles.effectsHead}>
            <h4>Effects</h4>
            <select
              className={styles.addEffect}
              value=""
              onChange={(event) => {
                const type = event.target.value as Effect['type']
                if (!type) return
                void edits.setTrackEffects(track.id, [...track.effects, EFFECT_DEFAULTS[type]])
              }}
            >
              <option value="">+ Add effect…</option>
              {Object.keys(EFFECT_DEFAULTS).map((type) => (
                <option key={type} value={type}>
                  {type[0].toUpperCase() + type.slice(1)}
                </option>
              ))}
            </select>
          </div>

          {track.effects.length === 0 && (
            <p className={styles.description} style={{ margin: 0 }}>
              No effects. Reverb gives an instrument a space to sit in; delay and chorus
              widen it.
            </p>
          )}

          {track.effects.map((effect, index) => (
            <div key={index} className={styles.effect}>
              <div className={styles.effectHead}>
                {effect.type[0].toUpperCase() + effect.type.slice(1)}
                <button
                  type="button"
                  className={styles.remove}
                  onClick={() =>
                    void edits.setTrackEffects(
                      track.id,
                      track.effects.filter((_, candidate) => candidate !== index),
                    )
                  }
                >
                  Remove
                </button>
              </div>

              <div className={styles.params}>
                {Object.entries(effect)
                  .filter(([key]) => key !== 'type' && key in EFFECT_RANGES)
                  .map(([key, value]) => {
                    const range = EFFECT_RANGES[key]
                    return (
                      <label key={key} className={styles.param}>
                        <span className={styles.paramLabel}>
                          {key}
                          <span className={styles.paramValue}>
                            {format(value as number)}
                            {range.unit ? ` ${range.unit}` : ''}
                          </span>
                        </span>
                        <input
                          type="range"
                          className={styles.slider}
                          min={range.min}
                          max={range.max}
                          step={range.step}
                          value={value as number}
                          onChange={(event) => {
                            const next = track.effects.map((candidate, position) =>
                              position === index
                                ? { ...candidate, [key]: Number(event.target.value) }
                                : candidate,
                            )
                            void edits.setTrackEffects(track.id, next as Effect[])
                          }}
                        />
                      </label>
                    )
                  })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

const ROLE_LABELS: Record<string, string> = {
  drums: 'Drums',
  bass: 'Bass',
  chords: 'Keys & guitars',
  lead: 'Leads & melody',
  pad: 'Pads & strings',
  fx: 'Effects',
  vocal: 'Vocal',
}

/** Trim trailing zeros so a slider reads 0.5 rather than 0.500000001. */
function format(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return Math.abs(value) >= 100 ? value.toFixed(0) : String(Math.round(value * 1000) / 1000)
}
