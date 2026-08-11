import type { TrackRole } from './song'

/**
 * The instrument catalog.
 *
 * Lives in shared rather than next to the audio engine because three consumers need
 * it: the engine builds Tone.js nodes from it, the browser panel lists it, and the
 * `list_instruments` tool hands it to the AI. That last one is why every parameter
 * carries a range and a description — a model that can see the bounds picks a real
 * value instead of guessing, and out-of-range edits get rejected at the schema.
 */

export interface ParamSpec {
  label: string
  min: number
  max: number
  default: number
  /** Shown in the UI and given to the AI so "1200" reads as Hz, not milliseconds. */
  unit?: string
}

export interface PresetSpec {
  id: string
  name: string
  /** The role this preset is the default for, if any. */
  role: TrackRole
  /** Written for the AI as much as the user: says what it sounds like, not how it works. */
  description: string
  params: Record<string, ParamSpec>
}

/** Shared by most synth voices, so a preset swap keeps the shape of the sound. */
const ENVELOPE_PARAMS: Record<string, ParamSpec> = {
  attack: { label: 'Attack', min: 0.001, max: 4, default: 0.01, unit: 's' },
  decay: { label: 'Decay', min: 0.01, max: 4, default: 0.2, unit: 's' },
  sustain: { label: 'Sustain', min: 0, max: 1, default: 0.5 },
  release: { label: 'Release', min: 0.01, max: 8, default: 0.8, unit: 's' },
}

export const PRESETS: readonly PresetSpec[] = [
  {
    id: 'drum-kit',
    name: 'Drum Kit',
    role: 'drums',
    description:
      'Synthesized kit — round kick, snappy noise snare, tight metallic hats. Responds to the General MIDI drum map: 36 kick, 38 snare, 42 closed hat, 46 open hat.',
    params: {
      tune: { label: 'Tune', min: -12, max: 12, default: 0, unit: 'st' },
      decay: { label: 'Decay', min: 0.05, max: 2, default: 0.4, unit: 's' },
      snap: { label: 'Snap', min: 0, max: 1, default: 0.5 },
    },
  },
  {
    id: 'analog-bass',
    name: 'Analog Bass',
    role: 'bass',
    description: 'Fat monophonic sawtooth bass with a resonant low-pass filter. Sits under everything.',
    params: {
      ...ENVELOPE_PARAMS,
      cutoff: { label: 'Cutoff', min: 60, max: 8000, default: 700, unit: 'Hz' },
      resonance: { label: 'Resonance', min: 0, max: 16, default: 3 },
      glide: { label: 'Glide', min: 0, max: 0.4, default: 0, unit: 's' },
    },
  },
  {
    id: 'rhodes',
    name: 'Rhodes',
    role: 'chords',
    description: 'Warm electric piano with a bell-like attack. The default voice for chords.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.001, max: 0.4, default: 0.004, unit: 's' },
      decay: { label: 'Decay', min: 0.1, max: 6, default: 2.4, unit: 's' },
      sustain: { label: 'Sustain', min: 0, max: 1, default: 0.18 },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.45 },
    },
  },
  {
    id: 'warm-pad',
    name: 'Warm Pad',
    role: 'pad',
    description: 'Slow, breathing polyphonic pad with detuned voices. Fills space behind the arrangement.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.05, max: 4, default: 1.2, unit: 's' },
      release: { label: 'Release', min: 0.2, max: 8, default: 3, unit: 's' },
      detune: { label: 'Detune', min: 0, max: 40, default: 12, unit: 'cent' },
      cutoff: { label: 'Cutoff', min: 200, max: 12000, default: 2200, unit: 'Hz' },
    },
  },
  {
    id: 'pluck-lead',
    name: 'Pluck Lead',
    role: 'lead',
    description: 'Short percussive lead with a bright attack and quick decay. Cuts through a busy mix.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.001, max: 0.2, default: 0.002, unit: 's' },
      decay: { label: 'Decay', min: 0.05, max: 2, default: 0.35, unit: 's' },
      sustain: { label: 'Sustain', min: 0, max: 1, default: 0 },
      tone: { label: 'Tone', min: 0, max: 1, default: 0.6 },
    },
  },
  {
    id: 'noise-sweep',
    name: 'Noise Sweep',
    role: 'fx',
    description: 'Filtered noise riser and downlifter. Use it to mark a transition into a section.',
    params: {
      attack: { label: 'Attack', min: 0.01, max: 6, default: 1.5, unit: 's' },
      release: { label: 'Release', min: 0.05, max: 6, default: 1, unit: 's' },
      sweepFrom: { label: 'Sweep from', min: 100, max: 8000, default: 400, unit: 'Hz' },
      sweepTo: { label: 'Sweep to', min: 200, max: 16000, default: 9000, unit: 'Hz' },
    },
  },
]

const PRESET_BY_ID = new Map(PRESETS.map((preset) => [preset.id, preset]))

export function getPreset(id: string): PresetSpec | undefined {
  return PRESET_BY_ID.get(id)
}

/**
 * Merge a track's stored parameters over the preset defaults, dropping anything the
 * preset doesn't define and clamping the rest into range. A stale parameter left over
 * from a preset swap is ignored rather than reaching the audio graph as NaN.
 */
export function resolveParams(presetId: string, params: Record<string, number>): Record<string, number> {
  const preset = PRESET_BY_ID.get(presetId)
  if (!preset) return {}

  const resolved: Record<string, number> = {}
  for (const [key, spec] of Object.entries(preset.params)) {
    const value = params[key]
    resolved[key] =
      typeof value === 'number' && Number.isFinite(value)
        ? Math.min(spec.max, Math.max(spec.min, value))
        : spec.default
  }
  return resolved
}

/** General MIDI drum map, the subset the kit actually voices. */
export const DRUM_MAP = {
  36: 'kick',
  38: 'snare',
  40: 'snare',
  42: 'hihat',
  44: 'hihat',
  46: 'openhat',
  49: 'crash',
  51: 'ride',
} as const

export type DrumVoice = (typeof DRUM_MAP)[keyof typeof DRUM_MAP]

export function drumVoiceFor(pitch: number): DrumVoice | undefined {
  return DRUM_MAP[pitch as keyof typeof DRUM_MAP]
}
