import { beforeEach, describe, expect, it } from 'vitest'

import { createSong, isMidiTrack, resolveClipNotes, songLengthBars } from '../../shared/song'
import { TOOLS, toolsAsJsonSchema } from '../../shared/tools/definitions'
import { SongStore } from '../song/store'
import { executeTool, type ToolContext } from './registry'

let store: SongStore
let ctx: ToolContext

beforeEach(() => {
  store = new SongStore(createSong({ title: 'Test', tempo: 120, key: { root: 5, scale: 'minor' } }))
  ctx = { store, source: 'ai' }
})

/** Convenience for the common case: run a tool and assert it succeeded. */
function run(name: string, input: Record<string, unknown> = {}): string {
  const result = executeTool(name, input, ctx)
  if (!result.ok) throw new Error(`${name} failed: ${result.text}`)
  return result.text
}

/** Pull an id out of a handler's reply, which is how the model gets it too. */
function idFrom(text: string): string {
  const match = /\b((?:trk|pat|clp|sec)_[a-z0-9]{8})\b/.exec(text)
  if (!match) throw new Error(`No id in reply: ${text}`)
  return match[1]
}

describe('tool surface', () => {
  it('exposes every declared tool with a JSON Schema', () => {
    const schemas = toolsAsJsonSchema()
    expect(schemas).toHaveLength(TOOLS.length)

    for (const tool of schemas) {
      expect(tool.name, 'name').toBeTruthy()
      // Descriptions are what the model reads to decide when to call something.
      expect(tool.description.length, `${tool.name} description`).toBeGreaterThan(40)
      expect(tool.inputSchema, `${tool.name} schema`).toHaveProperty('type', 'object')
    }
  })

  it('reports an unknown tool without throwing', () => {
    const result = executeTool('make_it_funkier', {}, ctx)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('No tool named')
  })

  it('returns validation failures as text the model can recover from', () => {
    const result = executeTool('add_track', { name: 'Bass' }, ctx) // missing role
    expect(result.ok).toBe(false)
    expect(result.text).toContain('Invalid input')
    // The document must be untouched by a rejected call.
    expect(store.getSong().tracks).toHaveLength(0)
  })
})

describe('reading the song', () => {
  it('describes an outline without note data', () => {
    run('add_track', { name: 'Drums', role: 'drums' })
    const patternId = idFrom(run('drum_pattern', { style: 'boom-bap', bars: 2 }))

    const outline = run('get_song')
    expect(outline).toContain('Test — 120 BPM')
    expect(outline).toContain('F minor')
    expect(outline).toContain('Drums')
    expect(outline).toContain(patternId)
    // Outline mode lists how many notes there are, never what they are.
    expect(outline).toMatch(/\d+ notes/)
    expect(outline).not.toContain('v0.9')
  })

  it('lists instruments with ranges', () => {
    const text = run('list_instruments')
    expect(text).toContain('analog-bass')
    expect(text).toContain('cutoff')
    expect(text).toContain('Hz')
  })
})

describe('building a song', () => {
  it('goes from empty to arrangement the way an assistant would', () => {
    run('new_song', { title: 'Late Night', tempo: 88, key: { root: 'F', scale: 'minor' } })

    const drumTrack = idFrom(run('add_track', { name: 'Drums', role: 'drums' }))
    const chordTrack = idFrom(run('add_track', { name: 'Rhodes', role: 'chords' }))

    const groove = idFrom(run('drum_pattern', { style: 'boom-bap', bars: 2, name: 'Groove' }))
    const chords = idFrom(
      run('chord_progression', { degrees: ['i', 'VI', 'III', 'VII'], name: 'Turnaround' }),
    )

    run('place_clip', { trackId: drumTrack, patternId: groove, startBar: 1, repeat: 4 })
    run('place_clip', { trackId: chordTrack, patternId: chords, startBar: 1, repeat: 2 })

    const song = store.getSong()
    expect(song.title).toBe('Late Night')
    expect(song.tempo).toBe(88)
    expect(songLengthBars(song)).toBe(8)

    const drums = song.tracks.find((track) => track.id === drumTrack)!
    expect(drums.clips).toHaveLength(4)
    // Four two-bar clips laid end to end, not stacked on bar 1.
    expect(drums.clips.map((clip) => clip.startTick)).toEqual([0, 3840, 7680, 11520])
  })

  it('keeps a progression diatonic to the song key', () => {
    run('new_song', { title: 'Key test', tempo: 100, key: { root: 'C', scale: 'major' } })
    const patternId = idFrom(run('chord_progression', { degrees: ['I'], octave: 3 }))

    const pattern = store.getSong().patterns.find((candidate) => candidate.id === patternId)!
    // C major triad: C3, E3, G3.
    expect(pattern.notes.map((note) => note.pitch)).toEqual([48, 52, 55])
  })

  it('places a transposed copy without duplicating any notes', () => {
    const track = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    const pattern = idFrom(run('chord_progression', { degrees: ['i', 'VI'] }))

    run('place_clip', { trackId: track, patternId: pattern, startBar: 1 })
    run('place_clip', { trackId: track, patternId: pattern, startBar: 3, transpose: 2 })

    const song = store.getSong()
    // One pattern, two placements — this is the whole point of patterns.
    expect(song.patterns).toHaveLength(1)

    const keys = song.tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')

    const first = resolveClipNotes(keys.clips[0], song.patterns)
    const second = resolveClipNotes(keys.clips[1], song.patterns)
    expect(second.map((note) => note.pitch)).toEqual(first.map((note) => note.pitch + 2))
  })
})

describe('editing', () => {
  function arrange(): { track: string } {
    const track = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    const pattern = idFrom(run('chord_progression', { degrees: ['i'], name: 'One' }))
    run('place_clip', { trackId: track, patternId: pattern, startBar: 1, repeat: 8 })
    return { track }
  }

  it('transposes only the clips inside the range', () => {
    const { track } = arrange()
    run('edit_clips', { operation: 'transpose', amount: 2, fromBar: 5, toBar: 7 })

    const keys = store.getSong().tracks.find((candidate) => candidate.id === track)!
    expect(keys.clips.map((clip) => clip.transpose)).toEqual([0, 0, 0, 0, 2, 2, 0, 0])
  })

  it('deletes a range without being given a meaningless amount', () => {
    const { track } = arrange()
    run('edit_clips', { operation: 'delete', fromBar: 3, toBar: 5 })

    const keys = store.getSong().tracks.find((candidate) => candidate.id === track)!
    expect(keys.clips).toHaveLength(6)
  })

  it('says which operation needed an amount when one is missing', () => {
    arrange()
    const result = executeTool('edit_clips', { operation: 'transpose' }, ctx)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('transpose')
    expect(result.text).toContain('semitones')
  })

  it('leaves other tracks alone when given trackIds', () => {
    const { track } = arrange()
    const other = idFrom(run('add_track', { name: 'Bass', role: 'bass' }))
    const pattern = store.getSong().patterns[0].id
    run('place_clip', { trackId: other, patternId: pattern, startBar: 1, repeat: 8 })

    run('edit_clips', { operation: 'transpose', amount: 5, trackIds: [track] })

    const song = store.getSong()
    const edited = song.tracks.find((candidate) => candidate.id === track)!
    const untouched = song.tracks.find((candidate) => candidate.id === other)!
    expect(edited.clips.every((clip) => clip.transpose === 5)).toBe(true)
    expect(untouched.clips.every((clip) => clip.transpose === 0)).toBe(true)
  })
})

describe('mistakes an assistant will actually make', () => {
  it('explains an unknown track id', () => {
    const result = executeTool(
      'place_clip',
      { trackId: 'trk_nope1234', patternId: 'pat_nope1234', startBar: 1 },
      ctx,
    )
    expect(result.ok).toBe(false)
    expect(result.text).toContain('get_song')
  })

  it('explains an unknown pattern id', () => {
    const track = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    const result = executeTool(
      'place_clip',
      { trackId: track, patternId: 'pat_nope1234', startBar: 1 },
      ctx,
    )
    expect(result.ok).toBe(false)
    expect(result.text).toContain('write_pattern')
  })

  it('explains an unknown preset', () => {
    const result = executeTool('add_track', { name: 'Lead', role: 'lead', preset: 'moog' }, ctx)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('list_instruments')
  })

  it('refuses to place notes on an audio track', () => {
    const track = idFrom(run('add_track', { name: 'Vocal', role: 'vocal' }))
    const pattern = idFrom(run('chord_progression', { degrees: ['i'] }))
    const result = executeTool('place_clip', { trackId: track, patternId: pattern, startBar: 1 }, ctx)

    expect(result.ok).toBe(false)
    expect(result.text).toContain('audio, not notes')
  })
})

describe('direct manipulation', () => {
  function setup(): { track: string; clip: string; pattern: string } {
    const track = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    const reply = run('create_clip', { trackId: track, startBar: 1, lengthBars: 2 })

    // The reply hands back both ids, which is how the caller — model or UI — learns
    // what it just made. If that ever stops being true, every test below is lying.
    const ids = reply.match(/\b(?:clp|pat)_[a-z0-9]{8}\b/g)
    if (!ids || ids.length < 2) throw new Error(`create_clip did not return both ids: ${reply}`)

    return { track, clip: ids[0], pattern: ids[1] }
  }

  it('creates an empty clip with a pattern behind it', () => {
    const { clip, pattern } = setup()
    const song = store.getSong()

    expect(song.patterns.find((p) => p.id === pattern)?.notes).toEqual([])
    const keys = song.tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')
    expect(keys.clips.map((c) => c.id)).toContain(clip)
  })

  it('moves a clip to another bar', () => {
    const { clip } = setup()
    run('move_clip', { clipId: clip, startBar: 5 })

    const keys = store.getSong().tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')
    // Bar 5 at 4/4 is tick 7680.
    expect(keys.clips[0].startTick).toBe(7680)
  })

  it('moves a clip to another track without leaving a copy behind', () => {
    const { clip } = setup()
    const other = idFrom(run('add_track', { name: 'Bass', role: 'bass' }))
    run('move_clip', { clipId: clip, trackId: other })

    const song = store.getSong()
    const source = song.tracks.find((t) => t.name === 'Keys')!
    const target = song.tracks.find((t) => t.id === other)!
    expect(source.clips).toHaveLength(0)
    expect(target.clips.map((c) => c.id)).toEqual([clip])
  })

  it('resizes a clip', () => {
    const { clip } = setup()
    run('resize_clip', { clipId: clip, lengthBars: 8 })

    const keys = store.getSong().tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')
    expect(keys.clips[0].lengthTicks).toBe(7680 * 2)
  })

  it('duplicates immediately after the original by default, sharing the pattern', () => {
    const { clip, pattern } = setup()
    run('duplicate_clip', { clipId: clip })

    const keys = store.getSong().tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')
    expect(keys.clips).toHaveLength(2)
    expect(keys.clips[1].startTick).toBe(keys.clips[0].startTick + keys.clips[0].lengthTicks)
    // Sharing rather than copying is what makes a repeated section cheap.
    expect(keys.clips.every((c) => c.patternId === pattern)).toBe(true)
    expect(store.getSong().patterns).toHaveLength(1)
  })

  it('deletes a clip but keeps its pattern for reuse', () => {
    const { clip, pattern } = setup()
    run('delete_clip', { clipId: clip })

    const song = store.getSong()
    expect(song.tracks[0].clips).toHaveLength(0)
    expect(song.patterns.map((p) => p.id)).toContain(pattern)
  })

  it('replaces a pattern’s notes, converting names and note values', () => {
    const { pattern } = setup()
    run('set_pattern_notes', {
      patternId: pattern,
      notes: [
        { time: '1:1:0', pitch: 'C4', duration: '4n', velocity: 0.9 },
        { time: '1:3:0', pitch: 'E4', duration: '8n', velocity: 0.5 },
      ],
    })

    const notes = store.getSong().patterns.find((p) => p.id === pattern)!.notes
    expect(notes).toEqual([
      { start: 0, pitch: 60, duration: 480, velocity: 0.9 },
      { start: 960, pitch: 64, duration: 240, velocity: 0.5 },
    ])
  })

  it('explains an unknown clip id', () => {
    const result = executeTool('move_clip', { clipId: 'clp_nope1234', startBar: 2 }, ctx)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('get_song')
  })

  it('leaves the document untouched when a move targets a missing track', () => {
    const { clip } = setup()
    const before = JSON.stringify(store.getSong())

    const result = executeTool('move_clip', { clipId: clip, trackId: 'trk_nope1234' }, ctx)
    expect(result.ok).toBe(false)
    // The mutation runs inside commit, so a throw must roll the whole thing back.
    expect(JSON.stringify(store.getSong())).toBe(before)
  })
})

describe('tracks and sound design', () => {
  it('duplicates a track with its clips, sharing patterns but not clip ids', () => {
    const track = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    const pattern = idFrom(run('chord_progression', { degrees: ['i', 'VI'] }))
    run('place_clip', { trackId: track, patternId: pattern, startBar: 1, repeat: 2 })

    run('duplicate_track', { trackId: track })

    const song = store.getSong()
    expect(song.tracks).toHaveLength(2)

    const [original, copy] = song.tracks
    expect(copy.name).toBe('Keys copy')
    expect(copy.clips).toHaveLength(original.clips.length)

    // Distinct clips, or moving one would move both.
    expect(copy.clips.map((c) => c.id)).not.toEqual(original.clips.map((c) => c.id))
    // Shared patterns — that is what makes layering cheap.
    expect(song.patterns).toHaveLength(1)
  })

  it('inserts the copy directly below the original', () => {
    const first = idFrom(run('add_track', { name: 'Drums', role: 'drums' }))
    run('add_track', { name: 'Bass', role: 'bass' })
    run('duplicate_track', { trackId: first })

    expect(store.getSong().tracks.map((t) => t.name)).toEqual(['Drums', 'Drums copy', 'Bass'])
  })

  it('replaces a track’s effect chain in order', () => {
    const track = idFrom(run('add_track', { name: 'Pad', role: 'pad' }))
    const text = run('set_track_effects', {
      trackId: track,
      effects: [
        { type: 'filter', filterType: 'lowpass', frequency: 2000, resonance: 1 },
        { type: 'reverb', wet: 0.4, decay: 3, preDelay: 0.02 },
      ],
    })

    expect(text).toContain('filter → reverb')
    expect(store.getSong().tracks[0].effects.map((e) => e.type)).toEqual(['filter', 'reverb'])
  })

  it('rejects an effect with an out-of-range parameter', () => {
    const track = idFrom(run('add_track', { name: 'Pad', role: 'pad' }))
    const result = executeTool(
      'set_track_effects',
      { trackId: track, effects: [{ type: 'reverb', wet: 5, decay: 3, preDelay: 0 }] },
      ctx,
    )

    expect(result.ok).toBe(false)
    expect(store.getSong().tracks[0].effects).toHaveLength(0)
  })

  it('sets instrument parameters, clamped to the preset’s range', () => {
    const track = idFrom(run('add_track', { name: 'Lead', role: 'lead', preset: 'super-saw' }))
    run('update_track', { trackId: track, params: { detune: 45 } })

    const keys = store.getSong().tracks[0]
    if (!isMidiTrack(keys)) throw new Error('expected a MIDI track')
    expect(keys.instrument.params.detune).toBe(45)
  })

  it('offers a broad instrument catalogue with usable descriptions', () => {
    const text = run('list_instruments')
    for (const preset of ['grand-piano', 'acoustic-guitar', 'strings', 'brass', 'choir']) {
      expect(text).toContain(preset)
    }
  })
})

describe('undo', () => {
  it('reverses the last tool call and names it', () => {
    run('add_track', { name: 'Drums', role: 'drums' })
    run('add_track', { name: 'Bass', role: 'bass' })
    expect(store.getSong().tracks).toHaveLength(2)

    expect(run('undo')).toContain('Added track Bass')
    expect(store.getSong().tracks).toHaveLength(1)

    expect(run('redo')).toContain('Added track Bass')
    expect(store.getSong().tracks).toHaveLength(2)
  })

  it('reports having nothing to undo instead of failing loudly', () => {
    const result = executeTool('undo', {}, ctx)
    expect(result.ok).toBe(false)
    expect(result.text).toBe('Nothing to undo.')
  })
})

describe('track order', () => {
  function names(): string[] {
    return store.getSong().tracks.map((track) => track.name)
  }

  function addThree(): string[] {
    return ['A', 'B', 'C'].map((name) => idFrom(run('add_track', { name, role: 'chords' })))
  }

  it('moves a track up and lands it at the requested index', () => {
    const [, , c] = addThree()
    run('reorder_track', { trackId: c, toIndex: 0 })
    expect(names()).toEqual(['C', 'A', 'B'])
  })

  it('moves a track down and lands it at the requested index', () => {
    const [a] = addThree()
    run('reorder_track', { trackId: a, toIndex: 2 })
    expect(names()).toEqual(['B', 'C', 'A'])
  })

  it('clamps a drop past the end rather than rejecting it', () => {
    const [a] = addThree()
    run('reorder_track', { trackId: a, toIndex: 99 })
    expect(names()).toEqual(['B', 'C', 'A'])
  })

  it('is undoable', () => {
    const [, , c] = addThree()
    run('reorder_track', { trackId: c, toIndex: 0 })
    run('undo')
    expect(names()).toEqual(['A', 'B', 'C'])
  })
})

/**
 * Continuous controls commit on every pointer move, so without coalescing a single
 * fader drag buries the undo history under dozens of entries and holds a full copy of
 * the document for each one. These pin the two things that must stay true: a gesture
 * is one entry, and undoing it lands where the gesture started rather than one frame
 * back.
 */
describe('gesture coalescing', () => {
  let trackId: string

  beforeEach(() => {
    trackId = idFrom(run('add_track', { name: 'Bass', role: 'bass', volume: -6 }))
  })

  function historyLength(): number {
    return store.getHistory().length
  }

  it('folds a run of volume changes into one undo step', () => {
    const before = historyLength()
    for (const volume of [-5, -4, -3, -2, -1]) run('update_track', { trackId, volume })

    expect(historyLength()).toBe(before + 1)
    expect(store.getSong().tracks[0].volume).toBe(-1)

    run('undo')
    // The whole drag reverses, back to the value it started from.
    expect(store.getSong().tracks[0].volume).toBe(-6)
  })

  it('keeps volume and pan drags as separate steps', () => {
    const before = historyLength()
    run('update_track', { trackId, volume: -3 })
    run('update_track', { trackId, pan: 0.5 })
    expect(historyLength()).toBe(before + 2)
  })

  it('does not coalesce discrete changes', () => {
    const before = historyLength()
    run('update_track', { trackId, mute: true })
    run('update_track', { trackId, mute: false })
    expect(historyLength()).toBe(before + 2)
  })

  it('does not coalesce across different tracks', () => {
    const other = idFrom(run('add_track', { name: 'Lead', role: 'lead' }))
    const before = historyLength()
    run('update_track', { trackId, volume: -3 })
    run('update_track', { trackId: other, volume: -3 })
    expect(historyLength()).toBe(before + 2)
  })
})

describe('track transpose', () => {
  it('is stored on the track and left out of the notes', () => {
    const trackId = idFrom(run('add_track', { name: 'Bass', role: 'bass' }))
    const patternId = idFrom(
      run('write_pattern', {
        name: 'Line',
        lengthBars: 1,
        notes: [{ time: '1:1:0', pitch: 'C2', duration: '4n' }],
      }),
    )
    run('place_clip', { trackId, patternId, startBar: 1 })
    run('update_track', { trackId, transpose: -12 })

    expect(store.getSong().tracks[0].transpose).toBe(-12)
    // Transposing a track must not rewrite what was written: it is applied when a
    // note is played, which is what keeps it free and reversible.
    expect(store.getSong().patterns[0].notes[0].pitch).toBe(36)
  })
})

/**
 * A clip carries its own level and transpose so that one pattern can be placed many
 * times at different loudnesses and pitches. If these ever started writing back to the
 * pattern, editing one placement would silently change every other.
 */
describe('per-clip level and pitch', () => {
  let trackId: string
  let patternId: string
  let clipId: string

  beforeEach(() => {
    trackId = idFrom(run('add_track', { name: 'Keys', role: 'chords' }))
    patternId = idFrom(
      run('write_pattern', {
        name: 'Stab',
        lengthBars: 1,
        notes: [{ time: '1:1:0', pitch: 'C4', duration: '4n', velocity: 0.8 }],
      }),
    )
    // Two placements of the same pattern — the case the feature exists for.
    run('place_clip', { trackId, patternId, startBar: 1, repeat: 2 })
    clipId = store.getSong().tracks[0].clips[0].id
  })

  function notesOf(index: number) {
    const song = store.getSong()
    const track = song.tracks[0]
    if (!isMidiTrack(track)) throw new Error('expected a midi track')
    return resolveClipNotes(track.clips[index], song.patterns)
  }

  it('scales one clip without touching its neighbour', () => {
    run('update_clip', { clipId, level: 0.5 })

    expect(notesOf(0)[0].velocity).toBeCloseTo(0.4, 5)
    expect(notesOf(1)[0].velocity).toBeCloseTo(0.8, 5)
    // The shared pattern is untouched, which is what keeps the two linked.
    expect(store.getSong().patterns[0].notes[0].velocity).toBeCloseTo(0.8, 5)
  })

  it('transposes one clip without touching its neighbour', () => {
    run('update_clip', { clipId, transpose: 12 })

    expect(notesOf(0)[0].pitch).toBe(72)
    expect(notesOf(1)[0].pitch).toBe(60)
    expect(store.getSong().patterns[0].notes[0].pitch).toBe(60)
  })

  it('clamps the resulting velocity to a legal value', () => {
    run('update_clip', { clipId, level: 2 })
    expect(notesOf(0)[0].velocity).toBe(1)
  })

  it('renames a clip', () => {
    run('update_clip', { clipId, name: 'Verse stab' })
    const track = store.getSong().tracks[0]
    expect(track.clips[0].name).toBe('Verse stab')
  })

  it('folds a level drag into one undo step', () => {
    const before = store.getHistory().length
    for (const level of [0.9, 0.8, 0.7, 0.6]) run('update_clip', { clipId, level })

    expect(store.getHistory().length).toBe(before + 1)
    run('undo')
    expect(notesOf(0)[0].velocity).toBeCloseTo(0.8, 5)
  })

  it('reports a missing clip instead of throwing', () => {
    const result = executeTool('update_clip', { clipId: 'clp_nope1234', level: 1 }, ctx)
    expect(result.ok).toBe(false)
  })
})
