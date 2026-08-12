import { z } from 'zod'

import { effectSchema, scaleNameSchema, trackRoleSchema, trackSchema } from '../song/schema'

/**
 * Input schemas for the AI-facing tool surface.
 *
 * These are the boundary. Inside the app, time is ticks and pitch is a MIDI number;
 * here both are written the way a musician would say them — `"5:2:240"`, `"C4"`,
 * `"8n."` — because that is what a language model reasons about accurately. Handlers
 * convert. Nothing downstream of a handler should ever see a note name.
 *
 * Every `.describe()` is documentation the model actually reads. Ranges and units
 * belong in them: a model that can see the bounds picks a real value instead of
 * guessing and being rejected.
 */

/** A bar number, 1-based, as every DAW and musician counts. */
const barNumber = z.number().min(1).describe('Bar number, counting from 1.')

const position = z
  .union([z.string(), z.number()])
  .describe(
    'Position as "bar", "bar:beat" or "bar:beat:tick" — e.g. "5" or "5:2:240". Bars and beats count from 1. There are 480 ticks to a quarter note.',
  )

const duration = z
  .union([z.string(), z.number()])
  .describe(
    'Note value: "1n" whole, "2n" half, "4n" quarter, "8n" eighth, "16n" sixteenth. Add "." to dot it ("4n."), "t" for a triplet ("8t"), or "1m" for one bar.',
  )

const pitch = z
  .union([z.string(), z.number()])
  .describe('Note name such as "C4", "F#2" or "Bb3", or a MIDI number 0-127. C4 is middle C.')

export const noteInputSchema = z.object({
  time: position.describe('Position relative to the start of the pattern. Bar 1 is its beginning.'),
  pitch,
  duration: duration.default('4n'),
  velocity: z.number().min(0).max(1).default(0.8).describe('Loudness, 0 to 1.'),
})

const keyInput = z
  .object({
    root: z.string().describe('Tonic note name without an octave, e.g. "F" or "Bb".'),
    scale: scaleNameSchema,
  })
  .describe('Musical key.')

// ---------------------------------------------------------------------------

export const getSongSchema = z.object({
  detail: z
    .enum(['outline', 'full'])
    .default('outline')
    .describe(
      '"outline" gives structure, tracks and clip placements without note data and is almost always what you want. "full" includes every note and can be very large.',
    ),
  trackIds: z
    .array(z.string())
    .optional()
    .describe('Limit the result to these tracks. Omit for all of them.'),
})

export const newSongSchema = z.object({
  title: z.string(),
  tempo: z.number().min(20).max(300).describe('Beats per minute.'),
  key: keyInput,
  timeSignature: z
    .tuple([z.number().int().min(1).max(32), z.number().int()])
    .default([4, 4])
    .describe('Beats per bar and the note value that gets the beat, e.g. [4, 4] or [6, 8].'),
})

export const setSongSchema = z.object({
  title: z.string().optional(),
  tempo: z.number().min(20).max(300).optional(),
  key: keyInput.optional(),
  timeSignature: z
    .tuple([z.number().int().min(1).max(32), z.number().int()])
    .optional()
    .describe('Beats per bar and the note value that gets the beat, e.g. [4, 4] or [6, 8].'),
  lengthBars: z
    .number()
    .int()
    .min(1)
    .max(2048)
    .optional()
    .describe('How many bars of room the arrangement provides.'),
  sections: z
    .array(
      z.object({
        name: z.string().describe('e.g. "Intro", "Verse", "Chorus".'),
        startBar: barNumber,
        lengthBars: z.number().positive(),
      }),
    )
    .optional()
    .describe('Replaces the whole section list when given.'),
})

export const addTrackSchema = z.object({
  name: z.string().describe('Shown in the arrangement, e.g. "Bass" or "Lead Synth".'),
  role: trackRoleSchema.describe(
    'What the track is for. Determines the default instrument if no preset is given.',
  ),
  preset: z
    .string()
    .optional()
    .describe('Instrument preset id from list_instruments. Omit to use the default for the role.'),
  volume: z.number().min(-60).max(6).default(-6).describe('Decibels. 0 is unity gain.'),
  pan: z.number().min(-1).max(1).default(0).describe('-1 hard left, 0 centre, 1 hard right.'),
})

export const updateTrackSchema = z.object({
  trackId: z.string(),
  name: z.string().optional(),
  preset: z.string().optional(),
  params: z
    .record(z.string(), z.number())
    .optional()
    .describe('Instrument parameters. See list_instruments for names and ranges.'),
  volume: z.number().min(-60).max(6).optional(),
  pan: z.number().min(-1).max(1).optional(),
  transpose: z
    .number()
    .int()
    .min(-48)
    .max(48)
    .optional()
    .describe(
      'Semitones to shift everything on the track, e.g. -12 for an octave down. Applied on top of any per-clip transpose.',
    ),
  mute: z.boolean().optional(),
  solo: z.boolean().optional(),
  color: z.number().int().min(0).optional().describe('Index into the track colour palette.'),
})

/**
 * Move a track to a different position in the track list.
 *
 * Order is presentational — tracks are summed, so it changes nothing about the sound —
 * but it is how a project stays legible once it has a dozen of them, which is why it
 * belongs in the document rather than in renderer state.
 */
export const reorderTrackSchema = z.object({
  trackId: z.string(),
  toIndex: z
    .number()
    .int()
    .min(0)
    .describe('Zero-based position to move it to. 0 is the top of the arrangement.'),
})

/**
 * Paste a track copied earlier.
 *
 * Takes the whole track rather than an id so it still works after the original was
 * cut — an id-based paste would break exactly when someone used cut-then-paste, which
 * is the main reason to have cut at all. Ids are regenerated on arrival.
 */
export const pasteTrackSchema = z.object({
  track: trackSchema,
})

export const removeTrackSchema = z.object({ trackId: z.string() })

export const writePatternSchema = z.object({
  name: z.string().describe('e.g. "Verse bass" or "Four on the floor".'),
  lengthBars: z.number().positive(),
  notes: z.array(noteInputSchema),
})

export const placeClipSchema = z.object({
  trackId: z.string(),
  patternId: z.string().describe('Pattern to place. Write it first with write_pattern.'),
  startBar: barNumber,
  lengthBars: z
    .number()
    .positive()
    .optional()
    .describe("Defaults to the pattern's own length. Shorter values trim it."),
  repeat: z
    .number()
    .int()
    .min(1)
    .max(64)
    .default(1)
    .describe('Place this many copies back to back. The cheap way to fill an arrangement.'),
  transpose: z
    .number()
    .int()
    .min(-48)
    .max(48)
    .default(0)
    .describe('Semitones. Lets one pattern serve both a chorus and a modulated one.'),
})

export const editClipsSchema = z.object({
  trackIds: z.array(z.string()).optional().describe('Omit to affect every track.'),
  fromBar: barNumber.optional().describe('Omit to start at the beginning of the song.'),
  toBar: barNumber.optional().describe('Exclusive. Omit to run to the end of the song.'),
  operation: z.enum(['transpose', 'velocity', 'delete']),
  amount: z
    .number()
    .optional()
    .describe(
      'Required by transpose (semitones, positive or negative) and velocity (a multiplier, where 1 is unchanged). Omit it for delete.',
    ),
})

export const chordProgressionSchema = z.object({
  degrees: z
    .array(z.string())
    .min(1)
    .describe(
      'Roman numerals, one per bar: ["i", "VI", "III", "VII"]. Add "7" for a seventh ("V7"). Case is ignored — the key decides whether a chord is major or minor.',
    ),
  key: keyInput.optional().describe("Defaults to the song's key."),
  octave: z.number().int().min(0).max(8).default(3).describe('Octave of the lowest chord tone.'),
  barsPerChord: z.number().positive().default(1),
  name: z.string().default('Chords'),
})

export const drumPatternSchema = z.object({
  style: z.enum(['four-on-the-floor', 'boom-bap', 'trap', 'rock', 'half-time']),
  bars: z.number().int().min(1).max(16).default(2),
  intensity: z
    .number()
    .min(0)
    .max(1)
    .default(0.5)
    .describe('Density of hats and ghost notes, not loudness.'),
  name: z.string().default('Drums'),
})

// ---------------------------------------------------------------------------
// Direct manipulation
//
// These exist for the editing UI as much as for the assistant: a clip dragged with
// the mouse and a clip moved by prompt go through the same tool, so both are
// validated the same way and both land in the same undo history.
// ---------------------------------------------------------------------------

export const createClipSchema = z.object({
  trackId: z.string(),
  startBar: barNumber,
  lengthBars: z.number().positive().default(4),
  name: z.string().optional().describe('Name for the new pattern. Defaults to the track name.'),
})

export const moveClipSchema = z.object({
  clipId: z.string(),
  startBar: barNumber.optional().describe('Where to move it. Omit to keep its position.'),
  trackId: z
    .string()
    .optional()
    .describe('Move to a different track. Omit to keep it where it is.'),
})

export const resizeClipSchema = z.object({
  clipId: z.string(),
  lengthBars: z.number().positive(),
})

export const duplicateClipSchema = z.object({
  clipId: z.string(),
  startBar: barNumber
    .optional()
    .describe('Where to put the copy. Defaults to immediately after the original.'),
})

export const deleteClipSchema = z.object({ clipId: z.string() })

/**
 * Change one clip's own properties, without touching the pattern behind it.
 *
 * This is what makes a repeated pattern useful rather than restrictive: the same
 * chorus can sit quieter in verse 2 and an octave up in the last chorus while
 * remaining one set of notes that can still be edited in one place.
 */
export const updateClipSchema = z.object({
  clipId: z.string(),
  name: z.string().optional().describe('Label shown on the clip. Omit to keep the current one.'),
  level: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe(
      'Loudness of this clip alone, as a multiplier on its note velocities. 1 is unchanged, 0 is silent, 2 is twice as hard. Independent of the track fader.',
    ),
  transpose: z
    .number()
    .int()
    .min(-48)
    .max(48)
    .optional()
    .describe('Semitones for this clip alone, on top of the track transpose.'),
})

export const setPatternNotesSchema = z.object({
  patternId: z.string(),
  notes: z
    .array(noteInputSchema)
    .describe(
      'The complete new contents of the pattern — this replaces every note in it, so include the ones you are keeping.',
    ),
})

export const setTrackEffectsSchema = z.object({
  trackId: z.string(),
  effects: z
    .array(effectSchema)
    .describe(
      'The complete new effect chain, in order — this replaces the existing one, so include the effects you are keeping. Signal flows through them in the order given.',
    ),
})

export const duplicateTrackSchema = z.object({
  trackId: z.string(),
  name: z.string().optional().describe('Name for the copy. Defaults to "<name> copy".'),
})

export const emptySchema = z.object({})
