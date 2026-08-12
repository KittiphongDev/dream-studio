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

  // --- Keys ------------------------------------------------------------------
  {
    id: 'grand-piano',
    name: 'Grand Piano',
    role: 'chords',
    description:
      'Acoustic piano — struck attack, long ringing decay, softening tone as you play quieter. The default for anything written at a keyboard.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.001, max: 0.05, default: 0.002, unit: 's' },
      decay: { label: 'Decay', min: 0.5, max: 8, default: 3.2, unit: 's' },
      sustain: { label: 'Sustain', min: 0, max: 1, default: 0.08 },
      release: { label: 'Release', min: 0.1, max: 6, default: 1.2, unit: 's' },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.5 },
    },
  },
  {
    id: 'electric-organ',
    name: 'Electric Organ',
    role: 'chords',
    description:
      'Drawbar organ — instant attack, flat sustain, no decay. Add drive for rock, keep it clean for gospel and soul.',
    params: {
      drive: { label: 'Drive', min: 0, max: 1, default: 0.2 },
      percussion: { label: 'Percussion', min: 0, max: 1, default: 0.3 },
      vibrato: { label: 'Vibrato', min: 0, max: 1, default: 0.15 },
    },
  },
  {
    id: 'celesta',
    name: 'Celesta',
    role: 'lead',
    description:
      'Bell-like tuned percussion. Delicate and glassy — high counter-melodies and music-box textures.',
    params: {
      decay: { label: 'Decay', min: 0.3, max: 6, default: 2.2, unit: 's' },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.7 },
    },
  },

  // --- Guitars and plucked strings -------------------------------------------
  {
    id: 'acoustic-guitar',
    name: 'Acoustic Guitar',
    role: 'chords',
    description:
      'Steel-string guitar, modelled by plucking a resonating string. Bright attack decaying naturally. Strummed chords and fingerpicking.',
    params: {
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.6 },
      damping: { label: 'Damping', min: 0, max: 1, default: 0.35 },
      pluck: { label: 'Pluck hardness', min: 0, max: 1, default: 0.7 },
    },
  },
  {
    id: 'electric-guitar',
    name: 'Electric Guitar',
    role: 'lead',
    description:
      'Overdriven electric guitar. Sustains far longer than the acoustic and thickens with drive. Riffs and lead lines.',
    params: {
      drive: { label: 'Drive', min: 0, max: 1, default: 0.45 },
      tone: { label: 'Tone', min: 0, max: 1, default: 0.55 },
      damping: { label: 'Damping', min: 0, max: 1, default: 0.2 },
    },
  },
  {
    id: 'harp',
    name: 'Harp',
    role: 'lead',
    description: 'Soft plucked strings with a long shimmering decay. Glissandi and arpeggios.',
    params: {
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.45 },
      damping: { label: 'Damping', min: 0, max: 1, default: 0.12 },
    },
  },

  // --- Bowed strings ----------------------------------------------------------
  {
    id: 'strings',
    name: 'String Ensemble',
    role: 'pad',
    description:
      'Massed bowed strings. Slow swelling attack, wide warm body — a section rather than one player.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.05, max: 3, default: 0.45, unit: 's' },
      release: { label: 'Release', min: 0.2, max: 8, default: 2.4, unit: 's' },
      detune: { label: 'Ensemble width', min: 0, max: 50, default: 22, unit: 'cent' },
      cutoff: { label: 'Cutoff', min: 200, max: 12000, default: 3200, unit: 'Hz' },
    },
  },
  {
    id: 'solo-violin',
    name: 'Solo Violin',
    role: 'lead',
    description: 'A single bowed violin with vibrato. Expressive and forward — melodies, not chords.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.02, max: 1, default: 0.12, unit: 's' },
      vibrato: { label: 'Vibrato', min: 0, max: 1, default: 0.4 },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.55 },
    },
  },

  // --- Winds and brass --------------------------------------------------------
  {
    id: 'brass',
    name: 'Brass Section',
    role: 'lead',
    description:
      'Trumpets and trombones together. Blooms as it sustains and brightens the harder it is played. Stabs and fanfares.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.01, max: 0.5, default: 0.06, unit: 's' },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.6 },
      drive: { label: 'Drive', min: 0, max: 1, default: 0.25 },
    },
  },
  {
    id: 'flute',
    name: 'Flute',
    role: 'lead',
    description: 'Breathy wooden flute — near-pure tone with air noise on the attack. Sits above a pad.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.01, max: 0.6, default: 0.08, unit: 's' },
      breath: { label: 'Breath', min: 0, max: 1, default: 0.3 },
      vibrato: { label: 'Vibrato', min: 0, max: 1, default: 0.25 },
    },
  },

  // --- Synths -----------------------------------------------------------------
  {
    id: 'super-saw',
    name: 'Super Saw',
    role: 'lead',
    description: 'Stacked detuned sawtooths — the wide trance and festival lead. Deliberately unsubtle.',
    params: {
      ...ENVELOPE_PARAMS,
      detune: { label: 'Detune', min: 0, max: 60, default: 30, unit: 'cent' },
      cutoff: { label: 'Cutoff', min: 200, max: 16000, default: 6000, unit: 'Hz' },
      resonance: { label: 'Resonance', min: 0, max: 16, default: 2 },
    },
  },
  {
    id: 'sub-bass',
    name: 'Sub Bass',
    role: 'bass',
    description:
      'Near-pure sine bass. Felt more than heard — put it under a bass line rather than using it as one.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.001, max: 0.3, default: 0.01, unit: 's' },
      release: { label: 'Release', min: 0.05, max: 3, default: 0.4, unit: 's' },
      drive: { label: 'Drive', min: 0, max: 1, default: 0.1 },
    },
  },
  {
    id: 'fm-bell',
    name: 'FM Bell',
    role: 'lead',
    description: 'Metallic FM bell — inharmonic, glassy and long. Classic eighties digital tone.',
    params: {
      ...ENVELOPE_PARAMS,
      decay: { label: 'Decay', min: 0.2, max: 8, default: 2.6, unit: 's' },
      harmonicity: { label: 'Harmonicity', min: 0.5, max: 12, default: 3.5 },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.6 },
    },
  },
  {
    id: 'choir',
    name: 'Choir Pad',
    role: 'pad',
    description: 'Wordless voices. Slow, breathy and vowel-shaped — softer and more human than a synth pad.',
    params: {
      ...ENVELOPE_PARAMS,
      attack: { label: 'Attack', min: 0.1, max: 4, default: 0.9, unit: 's' },
      release: { label: 'Release', min: 0.3, max: 8, default: 2.8, unit: 's' },
      breath: { label: 'Breath', min: 0, max: 1, default: 0.25 },
      vowel: { label: 'Vowel', min: 0, max: 1, default: 0.4 },
    },
  },

  // --- Percussion --------------------------------------------------------------
  {
    id: 'electronic-kit',
    name: 'Electronic Kit',
    role: 'drums',
    description:
      'Analogue drum machine in the 808 tradition — long booming kick, thin snappy snare, metallic hats. Same General MIDI note map as the acoustic kit.',
    params: {
      tune: { label: 'Tune', min: -12, max: 12, default: 0, unit: 'st' },
      decay: { label: 'Decay', min: 0.05, max: 3, default: 0.8, unit: 's' },
      snap: { label: 'Snap', min: 0, max: 1, default: 0.4 },
      drive: { label: 'Drive', min: 0, max: 1, default: 0.25 },
    },
  },
  {
    id: 'marimba',
    name: 'Marimba',
    role: 'lead',
    description: 'Wooden tuned percussion. Warm, woody and short — ostinatos and playful melodies.',
    params: {
      decay: { label: 'Decay', min: 0.1, max: 3, default: 0.9, unit: 's' },
      brightness: { label: 'Brightness', min: 0, max: 1, default: 0.4 },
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
