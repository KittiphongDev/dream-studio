import { z } from 'zod'

import type { CommitSource } from '../../shared/history'
import { PRESETS, getPreset } from '../../shared/instruments'
import {
  barToTicks,
  buildGroove,
  chordMidiNotes,
  createAudioTrack,
  createClip,
  createId,
  createMidiTrack,
  createPattern,
  createSection,
  createSong,
  describeSong,
  isMidiTrack,
  parseDegree,
  parseDuration,
  parsePosition,
  pitchToMidi,
  songLengthBars,
  ticksPerBar,
  ticksToBar,
  toPitchClass,
  type Key,
  type MidiClip,
  type MidiTrack,
  type Note,
  type Song,
  type TimeSignature,
} from '../../shared/song'
import { TOOLS, getTool } from '../../shared/tools/definitions'
import * as schemas from '../../shared/tools/schemas'
import type { SongStore } from '../song/store'

/**
 * Tool handlers.
 *
 * Each returns a short line of text describing what happened. That text is what the
 * model sees, so it is written to be read: it confirms the change and hands back any id
 * the next call will need. Returning the whole song after every edit would be accurate
 * and would also fill the context window within a dozen calls.
 *
 * Every handler runs inside `store.commit`, so a malformed edit is rejected by schema
 * validation before it reaches the document, and every change is individually undoable.
 */

export interface ToolContext {
  store: SongStore
  source: CommitSource
}

export interface ToolResult {
  ok: boolean
  text: string
}

type Handler = (input: unknown, ctx: ToolContext) => ToolResult

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveKey(input: { root: string; scale: Key['scale'] } | undefined, song: Song): Key {
  if (!input) return song.key
  return { root: toPitchClass(input.root), scale: input.scale }
}

/** Locate a clip and the track holding it, or explain why not. Mutating callers pass
 *  the draft so the returned objects are the ones the commit will keep. */
function findClip(song: Song, clipId: string): { clip: MidiClip; track: MidiTrack } {
  for (const track of song.tracks) {
    if (!isMidiTrack(track)) continue
    const clip = track.clips.find((candidate) => candidate.id === clipId)
    if (clip) return { clip, track }
  }
  throw new Error(`No clip with id "${clipId}". Call get_song to see what exists.`)
}

function requireMidiTrack(song: Song, trackId: string): MidiTrack {
  const track = song.tracks.find((candidate) => candidate.id === trackId)
  if (!track) throw new Error(`No track with id "${trackId}". Call get_song to see what exists.`)
  if (!isMidiTrack(track)) throw new Error(`Track "${track.name}" holds audio, not notes.`)
  return track
}

/** Convert the note shape the tools accept into the document's ticks-and-MIDI form. */
function toNotes(
  input: readonly z.infer<typeof schemas.noteInputSchema>[],
  timeSignature: TimeSignature,
): Note[] {
  return input
    .map((note) => ({
      start: parsePosition(note.time, timeSignature),
      pitch: pitchToMidi(note.pitch),
      duration: parseDuration(note.duration, timeSignature),
      velocity: note.velocity,
    }))
    .sort((a, b) => a.start - b.start)
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const HANDLERS: Record<string, Handler> = {
  get_song(raw, { store }) {
    const input = schemas.getSongSchema.parse(raw)
    return { ok: true, text: describeSong(store.getSong(), input.detail, input.trackIds) }
  },

  list_instruments() {
    const lines = PRESETS.map((preset) => {
      const params = Object.entries(preset.params)
        .map(([key, spec]) => `${key} ${spec.min}-${spec.max}${spec.unit ? ` ${spec.unit}` : ''}`)
        .join(', ')
      return `  ${preset.id}  (${preset.role}) — ${preset.description}\n      params: ${params}`
    })
    return { ok: true, text: `Instrument presets:\n${lines.join('\n')}` }
  },

  new_song(raw, { store, source }) {
    const input = schemas.newSongSchema.parse(raw)
    const song = createSong({
      title: input.title,
      tempo: input.tempo,
      timeSignature: input.timeSignature as TimeSignature,
      key: { root: toPitchClass(input.key.root), scale: input.key.scale },
    })
    store.replace(`New song "${input.title}"`, source, song)
    return { ok: true, text: `Started "${input.title}" at ${input.tempo} BPM. It has no tracks yet.` }
  },

  set_song(raw, { store, source }) {
    const input = schemas.setSongSchema.parse(raw)
    const changes: string[] = []

    store.commit('Changed song settings', source, (draft) => {
      if (input.title !== undefined) {
        draft.title = input.title
        changes.push(`title "${input.title}"`)
      }
      if (input.tempo !== undefined) {
        draft.tempo = input.tempo
        changes.push(`${input.tempo} BPM`)
      }
      if (input.key !== undefined) {
        draft.key = { root: toPitchClass(input.key.root), scale: input.key.scale }
        changes.push(`key ${input.key.root} ${input.key.scale}`)
      }
      if (input.timeSignature !== undefined) {
        draft.timeSignature = input.timeSignature as TimeSignature
        changes.push(`${input.timeSignature[0]}/${input.timeSignature[1]}`)
      }
      if (input.lengthBars !== undefined) {
        draft.lengthBars = input.lengthBars
        changes.push(`${input.lengthBars} bars`)
      }
      if (input.sections !== undefined) {
        draft.sections = input.sections.map((section) =>
          createSection({
            name: section.name,
            startTick: barToTicks(section.startBar, draft.timeSignature),
            lengthTicks: Math.round(section.lengthBars * ticksPerBar(draft.timeSignature)),
          }),
        )
        changes.push(`${input.sections.length} sections`)
      }
    })

    return { ok: true, text: changes.length ? `Set ${changes.join(', ')}.` : 'Nothing to change.' }
  },

  add_track(raw, { store, source }) {
    const input = schemas.addTrackSchema.parse(raw)

    if (input.preset && !getPreset(input.preset)) {
      throw new Error(`No preset "${input.preset}". Call list_instruments to see the options.`)
    }

    const track =
      input.role === 'vocal'
        ? createAudioTrack({
            name: input.name,
            volume: input.volume,
            pan: input.pan,
            color: store.getSong().tracks.length,
          })
        : createMidiTrack({
            name: input.name,
            role: input.role,
            volume: input.volume,
            pan: input.pan,
            color: store.getSong().tracks.length,
            ...(input.preset ? { instrument: { preset: input.preset, params: {} } } : {}),
          })

    store.commit(`Added track ${input.name}`, source, (draft) => {
      draft.tracks.push(track)
    })

    const instrument = isMidiTrack(track) ? track.instrument.preset : 'audio'
    return { ok: true, text: `Added "${input.name}" (${instrument}). Track id: ${track.id}` }
  },

  update_track(raw, { store, source }) {
    const input = schemas.updateTrackSchema.parse(raw)

    if (input.preset && !getPreset(input.preset)) {
      throw new Error(`No preset "${input.preset}". Call list_instruments to see the options.`)
    }

    // Volume, pan and transpose are dragged, so an edit touching only those is one
    // step of a gesture and folds into a single undo entry. Anything else — a rename,
    // a mute, an instrument swap — is a discrete act and gets its own.
    const CONTINUOUS = ['volume', 'pan', 'transpose']
    const touched = Object.keys(input).filter(
      (field) => field !== 'trackId' && input[field as keyof typeof input] !== undefined,
    )
    const coalesceKey =
      touched.length > 0 && touched.every((field) => CONTINUOUS.includes(field))
        ? `update_track:${input.trackId}:${touched.sort().join(',')}`
        : undefined

    let name = ''
    store.commit(
      'Updated track',
      source,
      (draft) => {
        const track = draft.tracks.find((candidate) => candidate.id === input.trackId)
        if (!track) throw new Error(`No track with id "${input.trackId}".`)
        name = track.name

        if (input.name !== undefined) track.name = input.name
        if (input.volume !== undefined) track.volume = input.volume
        if (input.pan !== undefined) track.pan = input.pan
        if (input.transpose !== undefined) track.transpose = input.transpose
        if (input.mute !== undefined) track.mute = input.mute
        if (input.solo !== undefined) track.solo = input.solo
        if (input.color !== undefined) track.color = input.color

        if (input.preset !== undefined || input.params !== undefined) {
          if (!isMidiTrack(track)) throw new Error(`Track "${track.name}" has no instrument.`)
          if (input.preset !== undefined) track.instrument.preset = input.preset
          if (input.params !== undefined) {
            track.instrument.params = { ...track.instrument.params, ...input.params }
          }
        }
      },
      coalesceKey,
    )

    return { ok: true, text: `Updated "${input.name ?? name}".` }
  },

  reorder_track(raw, { store, source }) {
    const input = schemas.reorderTrackSchema.parse(raw)
    let name = ''
    let landedAt = 0

    store.commit('Reordered track', source, (draft) => {
      const from = draft.tracks.findIndex((track) => track.id === input.trackId)
      if (from === -1) throw new Error(`No track with id "${input.trackId}".`)
      name = draft.tracks[from].name

      // Clamped rather than rejected: a drag past the end of the list means "put it
      // last", which is what the user is asking for, not an error.
      const to = Math.min(input.toIndex, draft.tracks.length - 1)
      const [moved] = draft.tracks.splice(from, 1)
      draft.tracks.splice(to, 0, moved)
      landedAt = to
    })

    return { ok: true, text: `Moved "${name}" to position ${landedAt + 1}.` }
  },

  remove_track(raw, { store, source }) {
    const input = schemas.removeTrackSchema.parse(raw)
    let name = ''

    store.commit('Removed track', source, (draft) => {
      const index = draft.tracks.findIndex((track) => track.id === input.trackId)
      if (index === -1) throw new Error(`No track with id "${input.trackId}".`)
      name = draft.tracks[index].name
      draft.tracks.splice(index, 1)
    })

    return { ok: true, text: `Removed "${name}".` }
  },

  write_pattern(raw, { store, source }) {
    const input = schemas.writePatternSchema.parse(raw)
    const song = store.getSong()
    const lengthTicks = Math.round(input.lengthBars * ticksPerBar(song.timeSignature))

    const pattern = createPattern({
      name: input.name,
      lengthTicks,
      notes: toNotes(input.notes, song.timeSignature),
    })

    store.commit(`Wrote pattern ${input.name}`, source, (draft) => {
      draft.patterns.push(pattern)
    })

    return {
      ok: true,
      text: `Wrote "${input.name}" — ${input.lengthBars} bars, ${pattern.notes.length} notes. Pattern id: ${pattern.id}`,
    }
  },

  place_clip(raw, { store, source }) {
    const input = schemas.placeClipSchema.parse(raw)
    const song = store.getSong()

    requireMidiTrack(song, input.trackId)
    const pattern = song.patterns.find((candidate) => candidate.id === input.patternId)
    if (!pattern) {
      throw new Error(`No pattern with id "${input.patternId}". Write it first with write_pattern.`)
    }

    const perBar = ticksPerBar(song.timeSignature)
    const lengthTicks = input.lengthBars
      ? Math.round(input.lengthBars * perBar)
      : pattern.lengthTicks

    store.commit(`Placed ${pattern.name}`, source, (draft) => {
      const track = draft.tracks.find((candidate) => candidate.id === input.trackId)
      if (!track || !isMidiTrack(track)) throw new Error(`No track with id "${input.trackId}".`)

      for (let index = 0; index < input.repeat; index += 1) {
        track.clips.push(
          createClip({
            patternId: pattern.id,
            startTick: barToTicks(input.startBar, draft.timeSignature) + index * lengthTicks,
            lengthTicks,
            transpose: input.transpose,
          }),
        )
      }
      track.clips.sort((a, b) => a.startTick - b.startTick)
    })

    const plural = input.repeat === 1 ? 'clip' : 'clips'
    return {
      ok: true,
      text: `Placed ${input.repeat} ${plural} of "${pattern.name}" from bar ${input.startBar}. Song is now ${songLengthBars(store.getSong())} bars.`,
    }
  },

  edit_clips(raw, { store, source }) {
    const input = schemas.editClipsSchema.parse(raw)

    // Checked here rather than in the schema so the model gets a sentence naming the
    // operation it forgot an amount for, instead of a generic type error.
    if (input.operation !== 'delete' && input.amount === undefined) {
      throw new Error(
        `The "${input.operation}" operation needs an amount — semitones for transpose, a multiplier for velocity.`,
      )
    }
    const amount = input.amount ?? 0

    const song = store.getSong()
    const perBar = ticksPerBar(song.timeSignature)

    const from = input.fromBar ? barToTicks(input.fromBar, song.timeSignature) : 0
    const to = input.toBar
      ? barToTicks(input.toBar, song.timeSignature)
      : Math.max(from + perBar, songLengthBars(song) * perBar)

    let affected = 0

    store.commit(`${input.operation} bars ${input.fromBar ?? 1}+`, source, (draft) => {
      for (const track of draft.tracks) {
        if (input.trackIds && !input.trackIds.includes(track.id)) continue

        // A clip counts as inside the range if it overlaps it at all.
        const overlapping = track.clips.filter(
          (clip) => clip.startTick < to && clip.startTick + clip.lengthTicks > from,
        )
        affected += overlapping.length

        if (input.operation === 'delete') {
          track.clips = track.clips.filter((clip) => !overlapping.includes(clip)) as typeof track.clips
          continue
        }

        for (const clip of overlapping) {
          if (input.operation === 'transpose') {
            clip.transpose = Math.max(-48, Math.min(48, clip.transpose + Math.round(amount)))
          } else if ('velocityScale' in clip) {
            clip.velocityScale = Math.max(0, Math.min(2, clip.velocityScale * amount))
          }
        }
      }
    })

    const range = `bars ${input.fromBar ?? 1}${input.toBar ? ` to ${input.toBar - 1}` : ' onward'}`
    return { ok: true, text: `${input.operation}: ${affected} clips affected across ${range}.` }
  },

  chord_progression(raw, { store, source }) {
    const input = schemas.chordProgressionSchema.parse(raw)
    const song = store.getSong()
    const key = resolveKey(input.key, song)
    const perBar = ticksPerBar(song.timeSignature)
    const chordTicks = Math.round(input.barsPerChord * perBar)

    const notes: Note[] = []
    input.degrees.forEach((degree, index) => {
      for (const pitch of chordMidiNotes(parseDegree(degree), key, input.octave)) {
        notes.push({
          start: index * chordTicks,
          pitch,
          // Slightly short so chords breathe rather than running into each other.
          duration: Math.round(chordTicks * 0.92),
          velocity: 0.6,
        })
      }
    })

    const pattern = createPattern({
      name: input.name,
      lengthTicks: chordTicks * input.degrees.length,
      notes,
    })

    store.commit(`Wrote progression ${input.name}`, source, (draft) => {
      draft.patterns.push(pattern)
    })

    return {
      ok: true,
      text: `Wrote "${input.name}" — ${input.degrees.join(' ')} in ${input.key?.root ?? 'the song key'}, ${input.degrees.length * input.barsPerChord} bars. Pattern id: ${pattern.id}`,
    }
  },

  drum_pattern(raw, { store, source }) {
    const input = schemas.drumPatternSchema.parse(raw)
    const song = store.getSong()

    const pattern = createPattern({
      name: input.name,
      lengthTicks: input.bars * ticksPerBar(song.timeSignature),
      notes: buildGroove(input.style, input.bars, input.intensity, song.timeSignature),
    })

    store.commit(`Wrote drums ${input.name}`, source, (draft) => {
      draft.patterns.push(pattern)
    })

    return {
      ok: true,
      text: `Wrote "${input.name}" — ${input.style}, ${input.bars} bars, ${pattern.notes.length} hits. Pattern id: ${pattern.id}`,
    }
  },

  paste_track(raw, { store, source }) {
    const input = schemas.pasteTrackSchema.parse(raw)
    const song = store.getSong()

    // Fresh ids so the pasted track is independent of whatever it was copied from,
    // including a copy of itself pasted twice.
    const track = {
      ...(structuredClone(input.track) as typeof input.track),
      id: createId('trk'),
      color: song.tracks.length,
      solo: false,
    }
    track.clips = track.clips.map((clip) => ({ ...clip, id: createId('clp') })) as typeof track.clips

    // A second "Bass" beside the first is confusing; number them instead.
    let name = track.name
    for (let suffix = 2; song.tracks.some((candidate) => candidate.name === name); suffix += 1) {
      name = `${track.name} ${suffix}`
    }
    track.name = name

    store.commit(`Pasted ${name}`, source, (draft) => {
      draft.tracks.push(track)
    })

    return { ok: true, text: `Pasted "${name}" with ${track.clips.length} clips. Track id: ${track.id}` }
  },

  set_track_effects(raw, { store, source }) {
    const input = schemas.setTrackEffectsSchema.parse(raw)
    let name = ''

    store.commit('Changed effects', source, (draft) => {
      const track = draft.tracks.find((candidate) => candidate.id === input.trackId)
      if (!track) throw new Error(`No track with id "${input.trackId}".`)
      name = track.name
      track.effects = input.effects
    })

    const summary = input.effects.map((effect) => effect.type).join(' → ') || 'none'
    return { ok: true, text: `"${name}" effects: ${summary}` }
  },

  duplicate_track(raw, { store, source }) {
    const input = schemas.duplicateTrackSchema.parse(raw)
    const song = store.getSong()
    const original = song.tracks.find((candidate) => candidate.id === input.trackId)
    if (!original) throw new Error(`No track with id "${input.trackId}".`)

    const name = input.name ?? `${original.name} copy`
    // structuredClone then re-id: clips must be distinct objects with distinct ids, or
    // moving one would move both. Patterns are deliberately shared.
    const copy = {
      ...(structuredClone(original) as typeof original),
      id: createId('trk'),
      name,
      color: song.tracks.length,
      solo: false,
    }
    copy.clips = copy.clips.map((clip) => ({ ...clip, id: createId('clp') })) as typeof copy.clips

    store.commit(`Duplicated ${original.name}`, source, (draft) => {
      const index = draft.tracks.findIndex((candidate) => candidate.id === input.trackId)
      draft.tracks.splice(index + 1, 0, copy)
    })

    return {
      ok: true,
      text: `Duplicated "${original.name}" as "${name}" with ${copy.clips.length} clips. Track id: ${copy.id}`,
    }
  },

  create_clip(raw, { store, source }) {
    const input = schemas.createClipSchema.parse(raw)
    const song = store.getSong()
    const track = requireMidiTrack(song, input.trackId)

    const perBar = ticksPerBar(song.timeSignature)
    const pattern = createPattern({
      name: input.name ?? track.name,
      lengthTicks: Math.round(input.lengthBars * perBar),
      notes: [],
    })
    const clip = createClip({
      patternId: pattern.id,
      startTick: barToTicks(input.startBar, song.timeSignature),
      lengthTicks: pattern.lengthTicks,
    })

    store.commit(`Added clip on ${track.name}`, source, (draft) => {
      draft.patterns.push(pattern)
      const target = draft.tracks.find((candidate) => candidate.id === input.trackId)
      if (!target || !isMidiTrack(target)) throw new Error(`No track with id "${input.trackId}".`)
      target.clips.push(clip)
      target.clips.sort((a, b) => a.startTick - b.startTick)
    })

    return {
      ok: true,
      text: `Added an empty ${input.lengthBars}-bar clip at bar ${input.startBar} on "${track.name}". Clip id: ${clip.id}, pattern id: ${pattern.id}`,
    }
  },

  move_clip(raw, { store, source }) {
    const input = schemas.moveClipSchema.parse(raw)

    store.commit('Moved clip', source, (draft) => {
      const found = findClip(draft, input.clipId)
      const target =
        input.trackId === undefined
          ? found.track
          : draft.tracks.find((candidate) => candidate.id === input.trackId)

      if (!target) throw new Error(`No track with id "${input.trackId}".`)
      if (!isMidiTrack(target)) throw new Error(`Track "${target.name}" holds audio, not notes.`)

      if (input.startBar !== undefined) {
        found.clip.startTick = barToTicks(input.startBar, draft.timeSignature)
      }

      if (target.id !== found.track.id) {
        // Detach before attaching, so a failure can't leave the clip on both tracks.
        found.track.clips = found.track.clips.filter(
          (candidate) => candidate.id !== input.clipId,
        ) as typeof found.track.clips
        target.clips.push(found.clip)
      }

      target.clips.sort((a, b) => a.startTick - b.startTick)
    })

    return { ok: true, text: `Moved clip to bar ${input.startBar ?? 'unchanged'}.` }
  },

  resize_clip(raw, { store, source }) {
    const input = schemas.resizeClipSchema.parse(raw)

    store.commit('Resized clip', source, (draft) => {
      const { clip } = findClip(draft, input.clipId)
      clip.lengthTicks = Math.max(1, Math.round(input.lengthBars * ticksPerBar(draft.timeSignature)))
    })

    return { ok: true, text: `Clip is now ${input.lengthBars} bars.` }
  },

  duplicate_clip(raw, { store, source }) {
    const input = schemas.duplicateClipSchema.parse(raw)
    const song = store.getSong()
    const found = findClip(song, input.clipId)

    const startTick =
      input.startBar === undefined
        ? found.clip.startTick + found.clip.lengthTicks
        : barToTicks(input.startBar, song.timeSignature)

    // Shares the pattern rather than copying its notes — that is what makes a
    // repeated section cheap, and editing one copy update them all.
    const copy = createClip({ ...found.clip, id: createId('clp'), startTick })

    store.commit('Duplicated clip', source, (draft) => {
      const track = draft.tracks.find((candidate) => candidate.id === found.track.id)
      if (!track || !isMidiTrack(track)) throw new Error('Track disappeared.')
      track.clips.push(copy)
      track.clips.sort((a, b) => a.startTick - b.startTick)
    })

    return {
      ok: true,
      text: `Duplicated to bar ${Math.round(ticksToBar(startTick, song.timeSignature))}. Clip id: ${copy.id}`,
    }
  },

  delete_clip(raw, { store, source }) {
    const input = schemas.deleteClipSchema.parse(raw)

    store.commit('Deleted clip', source, (draft) => {
      const { track } = findClip(draft, input.clipId)
      track.clips = track.clips.filter(
        (candidate) => candidate.id !== input.clipId,
      ) as typeof track.clips
    })

    return { ok: true, text: 'Deleted clip.' }
  },

  update_clip(raw, { store, source }) {
    const input = schemas.updateClipSchema.parse(raw)

    // Level and transpose are dragged in the UI, so an edit touching only those folds
    // into one undo step — same rule as the track controls.
    const touched = Object.keys(input).filter(
      (field) => field !== 'clipId' && input[field as keyof typeof input] !== undefined,
    )
    const coalesceKey =
      touched.length > 0 && touched.every((field) => field === 'level' || field === 'transpose')
        ? `update_clip:${input.clipId}:${touched.sort().join(',')}`
        : undefined

    let label = ''
    store.commit(
      'Updated clip',
      source,
      (draft) => {
        const { clip } = findClip(draft, input.clipId)

        if (input.name !== undefined) clip.name = input.name
        // `level` is the user-facing name; the document stores it as a multiplier on
        // note velocity, which is what the engine and MIDI export both understand.
        if (input.level !== undefined) {
          if (!('velocityScale' in clip)) {
            throw new Error('Recorded audio has a gain, not a note level. Use its clip gain.')
          }
          clip.velocityScale = input.level
        }
        if (input.transpose !== undefined) clip.transpose = input.transpose

        label = clip.name ?? 'clip'
      },
      coalesceKey,
    )

    return { ok: true, text: `Updated ${label}.` }
  },

  set_pattern_notes(raw, { store, source }) {
    const input = schemas.setPatternNotesSchema.parse(raw)
    const song = store.getSong()
    const notes = toNotes(input.notes, song.timeSignature)

    let name = ''
    store.commit('Edited notes', source, (draft) => {
      const pattern = draft.patterns.find((candidate) => candidate.id === input.patternId)
      if (!pattern) {
        throw new Error(`No pattern with id "${input.patternId}". Call get_song to see what exists.`)
      }
      name = pattern.name
      pattern.notes = notes
    })

    return { ok: true, text: `"${name}" now has ${notes.length} notes.` }
  },

  undo(_raw, { store }) {
    const entry = store.undo()
    return entry
      ? { ok: true, text: `Undid: ${entry.label}` }
      : { ok: false, text: 'Nothing to undo.' }
  },

  redo(_raw, { store }) {
    const entry = store.redo()
    return entry
      ? { ok: true, text: `Redid: ${entry.label}` }
      : { ok: false, text: 'Nothing to redo.' }
  },
}

/**
 * Run a tool by name.
 *
 * Errors are returned as failed results rather than thrown, because the caller is a
 * language model: "no track with that id, call get_song" is something it can recover
 * from on the next turn, whereas an exception ends the conversation.
 */
export function executeTool(name: string, input: unknown, ctx: ToolContext): ToolResult {
  if (!getTool(name)) {
    return { ok: false, text: `No tool named "${name}". Available: ${TOOLS.map((t) => t.name).join(', ')}` }
  }

  const handler = HANDLERS[name]
  if (!handler) return { ok: false, text: `Tool "${name}" is declared but not implemented.` }

  try {
    return handler(input, ctx)
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issues = error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      return { ok: false, text: `Invalid input for ${name} — ${issues.join('; ')}` }
    }
    return { ok: false, text: error instanceof Error ? error.message : String(error) }
  }
}
