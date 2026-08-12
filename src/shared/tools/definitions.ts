import { z } from 'zod'

import * as schemas from './schemas'

/**
 * The tool surface, defined once.
 *
 * Two consumers execute against this list: the in-app assistant, which passes it to the
 * Anthropic API, and the MCP server, which exposes it to Claude Desktop. Defining it
 * twice would guarantee they drift; defining it here means a new tool appears in both
 * the moment it is added.
 *
 * The surface is deliberately small. Fine-grained tools ("set note velocity") burn a
 * round trip each; these are shaped so that one call does a musically meaningful amount
 * of work.
 */

export interface ToolDefinition {
  name: string
  /** Read by the model. Says when to reach for the tool, not how it is implemented. */
  description: string
  input: z.ZodType
}

export const TOOLS = [
  {
    name: 'get_song',
    description:
      'Read the current song. Start here before making changes so you know what exists. Returns an outline by default — structure, tracks and where clips sit — without note data.',
    input: schemas.getSongSchema,
  },
  {
    name: 'list_instruments',
    description:
      'List the available instrument presets with their parameters, ranges and units. Check this before setting instrument parameters rather than guessing names.',
    input: schemas.emptySchema,
  },
  {
    name: 'new_song',
    description:
      'Replace everything with a new, empty song. Destructive — the current arrangement is lost. Use set_song to change tempo or key without discarding the music.',
    input: schemas.newSongSchema,
  },
  {
    name: 'set_song',
    description:
      'Change the title, tempo, key or section layout of the existing song, keeping all its music.',
    input: schemas.setSongSchema,
  },
  {
    name: 'add_track',
    description: 'Add an instrument track. Returns its id, which you need to place clips on it.',
    input: schemas.addTrackSchema,
  },
  {
    name: 'update_track',
    description:
      'Change a track: rename it, swap the instrument, or adjust volume, pan, transpose, mute or solo.',
    input: schemas.updateTrackSchema,
  },
  {
    name: 'reorder_track',
    description:
      'Move a track up or down in the arrangement. Presentational only — it changes the running order of the track list, not the sound.',
    input: schemas.reorderTrackSchema,
  },
  {
    name: 'remove_track',
    description:
      'Delete a track along with every clip on it. Destructive, though undo will bring it back. Patterns the track referenced are left in place and can be reused.',
    input: schemas.removeTrackSchema,
  },
  {
    name: 'write_pattern',
    description:
      'Create a reusable block of notes. Patterns are placed onto tracks by place_clip and can be placed many times — write a chorus once and place it four times rather than writing the notes again.',
    input: schemas.writePatternSchema,
  },
  {
    name: 'place_clip',
    description:
      'Put a pattern onto a track at a given bar. Use `repeat` to fill several bars at once, and `transpose` to reuse a pattern at a different pitch.',
    input: schemas.placeClipSchema,
  },
  {
    name: 'edit_clips',
    description:
      'Transpose, scale the velocity of, or delete everything in a range of bars. The way to make broad changes such as "drop the drums for bars 9 to 12" or "lift the last chorus a tone".',
    input: schemas.editClipsSchema,
  },
  {
    name: 'chord_progression',
    description:
      'Build a chord pattern from roman numerals in the song key. Prefer this over writing chord notes by hand: it keeps the harmony diatonic and correct without you having to work out which notes are in the key.',
    input: schemas.chordProgressionSchema,
  },
  {
    name: 'drum_pattern',
    description:
      'Build a drum pattern in a named style. Prefer this over writing drum notes by hand — it uses the right General MIDI notes and a groove that sits well.',
    input: schemas.drumPatternSchema,
  },
  {
    name: 'paste_track',
    description:
      'Add a track that was copied earlier, given the whole track. Ids are regenerated, so the copy is independent of the original.',
    input: schemas.pasteTrackSchema,
  },
  {
    name: 'set_track_effects',
    description:
      'Replace a track’s effect chain. Reverb gives an instrument a space to sit in, delay and chorus widen it, a filter shapes its tone, and a compressor evens out its level.',
    input: schemas.setTrackEffectsSchema,
  },
  {
    name: 'duplicate_track',
    description:
      'Copy a track with all of its clips, instrument and mixer settings. The copy shares the same patterns, so it is a cheap way to layer a second instrument over the same part.',
    input: schemas.duplicateTrackSchema,
  },
  {
    name: 'create_clip',
    description:
      'Add an empty clip to a track, creating a pattern for it. Use this to make room before writing notes, when you want a blank clip rather than a copy of an existing pattern.',
    input: schemas.createClipSchema,
  },
  {
    name: 'move_clip',
    description: 'Move a clip to a different bar, a different track, or both.',
    input: schemas.moveClipSchema,
  },
  {
    name: 'resize_clip',
    description:
      'Change how many bars a clip covers. Shortening a clip trims what it plays without altering the underlying pattern.',
    input: schemas.resizeClipSchema,
  },
  {
    name: 'duplicate_clip',
    description:
      'Copy a clip elsewhere on the same track. The copy references the same pattern, so editing the notes changes both — that is usually what you want for a repeated section.',
    input: schemas.duplicateClipSchema,
  },
  {
    name: 'delete_clip',
    description:
      'Remove one clip. The pattern it referenced stays, so it can still be placed again.',
    input: schemas.deleteClipSchema,
  },
  {
    name: 'update_clip',
    description:
      "Change one clip's own level, transpose or label without touching the pattern behind it — so the same chorus can sit quieter in one place and higher in another.",
    input: schemas.updateClipSchema,
  },
  {
    name: 'set_pattern_notes',
    description:
      'Replace every note in a pattern. Use this to edit existing notes; to add music without disturbing what is there, prefer writing a new pattern. Every clip referencing the pattern changes.',
    input: schemas.setPatternNotesSchema,
  },
  {
    name: 'undo',
    description:
      'Reverse the most recent change to the song. Reach for this when an edit turned out wrong, rather than trying to construct an opposite edit by hand.',
    input: schemas.emptySchema,
  },
  {
    name: 'redo',
    description: 'Reapply the change that undo just reversed. Does nothing if there is none.',
    input: schemas.emptySchema,
  },
] as const satisfies readonly ToolDefinition[]

export type ToolName = (typeof TOOLS)[number]['name']

const BY_NAME = new Map<string, ToolDefinition>(TOOLS.map((tool) => [tool.name, tool]))

export function getTool(name: string): ToolDefinition | undefined {
  return BY_NAME.get(name)
}

/**
 * The tool list in the shape the Anthropic API and MCP both want: a name, a description
 * and a JSON Schema. Zod generates the schema, so the validation the handler performs and
 * the contract the model is shown can never disagree.
 */
export function toolsAsJsonSchema(): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}[] {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>,
  }))
}
