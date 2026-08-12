import { z } from 'zod'

/**
 * The song document.
 *
 * This schema is the contract between the AI, the main-process store and the audio
 * engine. Two conventions hold throughout:
 *
 *   - Time is integer ticks at PPQ 480, measured from the start of the song for
 *     clips and from the start of the clip for notes.
 *   - Pitch is a MIDI note number, 0-127.
 *
 * Bars, beats, note values and note names exist only at the boundaries — the tool
 * layer and the UI — and are converted by `./time`.
 */

export const SCHEMA_VERSION = 1

export const timeSignatureSchema = z.tuple([
  z.number().int().min(1).max(32),
  z.union([
    z.literal(1),
    z.literal(2),
    z.literal(4),
    z.literal(8),
    z.literal(16),
    z.literal(32),
  ]),
])

export const scaleNameSchema = z.enum([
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
])

export const keySchema = z.object({
  /** Pitch class of the tonic, 0 = C. */
  root: z.number().int().min(0).max(11),
  scale: scaleNameSchema,
})

export const trackRoleSchema = z.enum(['drums', 'bass', 'chords', 'lead', 'pad', 'fx', 'vocal'])

/**
 * A note.
 *
 * Deliberately has no id: notes are by far the most numerous objects in a song, and
 * ids would inflate both the file and every AI context window that reads it. The
 * piano roll addresses notes by index within their clip, and every AI-facing edit
 * operation works on ranges rather than individual notes.
 */
export const noteSchema = z.object({
  /** Ticks from the start of the containing clip or pattern. */
  start: z.number().int().min(0),
  duration: z.number().int().positive(),
  pitch: z.number().int().min(0).max(127),
  velocity: z.number().min(0).max(1),
})

/** A reusable block of notes. Placed into the arrangement by one or more clips. */
export const patternSchema = z.object({
  id: z.string(),
  name: z.string(),
  lengthTicks: z.number().int().positive(),
  notes: z.array(noteSchema),
})

/**
 * A placement on the timeline. A clip either references a pattern or carries its own
 * notes, never both.
 *
 * Pattern references are what keep a full arrangement small: an eight-bar chorus is
 * written once and placed four times. `transpose` lets the same pattern serve a
 * chorus and a modulated final chorus without duplicating a single note.
 */
export const midiClipSchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    startTick: z.number().int().min(0),
    lengthTicks: z.number().int().positive(),
    patternId: z.string().optional(),
    notes: z.array(noteSchema).optional(),
    /** Semitones applied to every note at playback time. */
    transpose: z.number().int().min(-48).max(48).default(0),
    /** Multiplier applied to every note velocity at playback time. */
    velocityScale: z.number().min(0).max(2).default(1),
  })
  .refine((clip) => (clip.patternId === undefined) !== (clip.notes === undefined), {
    message: 'A clip must have either a patternId or its own notes, but not both.',
  })

/**
 * A recorded or imported audio file belonging to the project.
 *
 * The file itself lives in the project folder's `audio/` directory, which is why a
 * project is a folder rather than a single document — audio cannot live inside JSON.
 * Waveform peak data is deliberately *not* stored here: it would dwarf everything
 * else in the file and in any AI context window that reads it. The renderer computes
 * peaks when it loads an asset and caches them in memory.
 */
export const audioAssetSchema = z.object({
  id: z.string(),
  /** Filename within the project's `audio/` directory. Never an absolute path, so a
   *  project folder stays portable between machines. */
  file: z.string(),
  /** What to show the user — the original name of an imported file. */
  name: z.string(),
  durationSeconds: z.number().positive(),
  sampleRate: z.number().int().positive(),
  channels: z.union([z.literal(1), z.literal(2)]),
})

/**
 * A placement of recorded audio on the timeline.
 *
 * Position is musical (ticks) but `offsetSeconds` is not: trimming into a recording
 * addresses the waveform itself, which does not stretch when the tempo changes. Mixing
 * the two units in one object is deliberate — pretending audio is tempo-relative is
 * how takes end up silently out of sync.
 */
export const audioClipSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  assetId: z.string(),
  startTick: z.number().int().min(0),
  lengthTicks: z.number().int().positive(),
  /** Trim from the start of the source audio. */
  offsetSeconds: z.number().min(0).default(0),
  gain: z.number().min(-60).max(12).default(0),
  fadeInSeconds: z.number().min(0).max(30).default(0),
  fadeOutSeconds: z.number().min(0).max(30).default(0),
  /** Semitones. Applied on top of any pitch correction. */
  transpose: z.number().min(-24).max(24).default(0),
})

/**
 * Pitch correction for an audio track.
 *
 * `key: null` means follow the song's key, which is the point of having a structured
 * document underneath: tuning doesn't have to ask what key you're in. An explicit key
 * is the escape hatch for a section that modulates away from the song.
 */
export const tuningSchema = z.object({
  enabled: z.boolean().default(false),
  /** 0 is a slow, natural drift toward the note; 1 snaps instantly and audibly. */
  retuneSpeed: z.number().min(0).max(1).default(0.6),
  /** How much of the detected error to correct. 0 leaves the take untouched. */
  strength: z.number().min(0).max(1).default(0.85),
  key: keySchema.nullable().default(null),
})

export const effectSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('reverb'),
    wet: z.number().min(0).max(1),
    decay: z.number().min(0.1).max(30),
    preDelay: z.number().min(0).max(1),
  }),
  z.object({
    type: z.literal('delay'),
    wet: z.number().min(0).max(1),
    /** In ticks, so tempo changes keep the delay in time. */
    delayTicks: z.number().int().positive(),
    feedback: z.number().min(0).max(0.95),
  }),
  z.object({
    type: z.literal('chorus'),
    wet: z.number().min(0).max(1),
    frequency: z.number().min(0.1).max(10),
    depth: z.number().min(0).max(1),
  }),
  z.object({
    type: z.literal('distortion'),
    wet: z.number().min(0).max(1),
    amount: z.number().min(0).max(1),
  }),
  z.object({
    type: z.literal('filter'),
    filterType: z.enum(['lowpass', 'highpass', 'bandpass']),
    frequency: z.number().min(20).max(20000),
    resonance: z.number().min(0).max(20),
  }),
  z.object({
    type: z.literal('compressor'),
    threshold: z.number().min(-60).max(0),
    ratio: z.number().min(1).max(20),
    attack: z.number().min(0).max(1),
    release: z.number().min(0).max(1),
  }),
  /**
   * Fade in and out across the whole song.
   *
   * Unlike the others this is not a filter but a scheduled gain envelope, so it is
   * anchored to song time rather than to each note. Times are in seconds because a
   * fade is heard as a duration, not as a number of bars — it should not change
   * length when the tempo does.
   */
  z.object({
    type: z.literal('fade'),
    fadeIn: z.number().min(0).max(60),
    fadeOut: z.number().min(0).max(60),
  }),
])

export const instrumentSchema = z.object({
  /** Id from the preset registry. Validated there rather than here, so adding a
   *  preset never requires a schema change or a document migration. */
  preset: z.string(),
  params: z.record(z.string(), z.number()).default({}),
})

/** Everything both kinds of track share. */
const trackBase = {
  id: z.string(),
  name: z.string(),
  role: trackRoleSchema,
  /** Decibels. 0 is unity gain. */
  volume: z.number().min(-60).max(6),
  pan: z.number().min(-1).max(1),
  /**
   * Semitones applied to everything on the track at playback time.
   *
   * Distinct from a clip's own transpose, and applied on top of it: this is the track
   * control a player reaches for ("put the bass down an octave"), while clip transpose
   * belongs to one placement. Because it is applied when a note is triggered rather
   * than written into the notes, changing it is free and never re-schedules anything.
   */
  transpose: z.number().int().min(-48).max(48).default(0),
  mute: z.boolean(),
  solo: z.boolean(),
  /** Index into the categorical track palette, not a raw color, so the whole
   *  project restyles with the theme. */
  color: z.number().int().min(0),
  effects: z.array(effectSchema),
}

/**
 * Tracks come in two kinds, discriminated rather than merged.
 *
 * A MIDI track is symbolic — notes, played by an instrument. An audio track is the
 * opposite — sound, with no notes to speak of. Giving them one shape with half the
 * fields optional would mean every consumer guessing which half is populated; the
 * union makes the compiler answer that instead.
 */
export const midiTrackSchema = z.object({
  ...trackBase,
  kind: z.literal('midi'),
  instrument: instrumentSchema,
  clips: z.array(midiClipSchema),
})

export const audioTrackSchema = z.object({
  ...trackBase,
  kind: z.literal('audio'),
  /** Armed to receive input on the next record pass. */
  armed: z.boolean().default(false),
  tuning: tuningSchema,
  clips: z.array(audioClipSchema),
})

export const trackSchema = z.discriminatedUnion('kind', [midiTrackSchema, audioTrackSchema])

/** A named span of the arrangement — intro, verse, chorus. Drives both the UI ruler
 *  and the vocabulary the AI uses to talk about structure. */
export const sectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  startTick: z.number().int().min(0),
  lengthTicks: z.number().int().positive(),
})

export const songSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  id: z.string(),
  title: z.string(),
  tempo: z.number().min(20).max(300),
  timeSignature: timeSignatureSchema,
  key: keySchema,
  sections: z.array(sectionSchema),
  patterns: z.array(patternSchema),
  /** How many bars the arrangement provides room for. Independent of where the last
   *  clip happens to sit, so a project can be laid out before it is filled in. */
  lengthBars: z.number().int().min(1).max(2048).default(64),
  /** Recorded and imported audio. The files sit in the project folder alongside this
   *  document; these entries are the index. */
  assets: z.array(audioAssetSchema),
  tracks: z.array(trackSchema),
  master: z.object({
    volume: z.number().min(-60).max(6),
    effects: z.array(effectSchema),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export type TimeSignatureValue = z.infer<typeof timeSignatureSchema>
export type ScaleName = z.infer<typeof scaleNameSchema>
export type Key = z.infer<typeof keySchema>
export type TrackRole = z.infer<typeof trackRoleSchema>
export type Note = z.infer<typeof noteSchema>
export type Pattern = z.infer<typeof patternSchema>
export type MidiClip = z.infer<typeof midiClipSchema>
export type AudioClip = z.infer<typeof audioClipSchema>
export type AudioAsset = z.infer<typeof audioAssetSchema>
export type Tuning = z.infer<typeof tuningSchema>
export type Effect = z.infer<typeof effectSchema>
export type Instrument = z.infer<typeof instrumentSchema>
export type MidiTrack = z.infer<typeof midiTrackSchema>
export type AudioTrack = z.infer<typeof audioTrackSchema>
export type Track = z.infer<typeof trackSchema>
export type Section = z.infer<typeof sectionSchema>
export type Song = z.infer<typeof songSchema>
