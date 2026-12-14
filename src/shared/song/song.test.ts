import { describe, expect, it } from 'vitest'

import { demoSong, isUntouchedDemo, webDemoSong } from './demo'
import {
  createAudioClip,
  createAudioTrack,
  createClip,
  createMidiTrack,
  createPattern,
  createSong,
  isAudioTrack,
  isMidiTrack,
  resolveClipNotes,
  songLengthBars,
  songLengthTicks,
} from './factory'
import { songSchema, type Note } from './schema'
import { PPQ } from './time'

const BAR = PPQ * 4

function note(start: number, pitch: number, duration = 480, velocity = 0.8): Note {
  return { start, pitch, duration, velocity }
}

describe('song document', () => {
  it('accepts a freshly created song', () => {
    expect(() => songSchema.parse(createSong())).not.toThrow()
  })

  it('accepts the demo song, which exercises patterns, sections and effects', () => {
    expect(() => songSchema.parse(demoSong())).not.toThrow()
  })

  it('fills defaults so a minimal AI-authored clip is still valid', () => {
    const song = createSong({
      patterns: [createPattern({ id: 'pat_x', name: 'P', lengthTicks: BAR, notes: [] })],
      tracks: [
        createMidiTrack({
          name: 'Keys',
          role: 'chords',
          // transpose and velocityScale deliberately omitted
          clips: [{ id: 'clp_x', startTick: 0, lengthTicks: BAR, patternId: 'pat_x' } as never],
        }),
      ],
    })

    const parsed = songSchema.parse(song)
    const track = parsed.tracks[0]
    if (!isMidiTrack(track)) throw new Error('expected a MIDI track')
    expect(track.clips[0].transpose).toBe(0)
    expect(track.clips[0].velocityScale).toBe(1)
  })
})

describe('track kinds', () => {
  it('discriminates MIDI and audio tracks', () => {
    const midi = createMidiTrack({ name: 'Bass', role: 'bass' })
    const audio = createAudioTrack({ name: 'Vocal' })

    expect(isMidiTrack(midi)).toBe(true)
    expect(isAudioTrack(midi)).toBe(false)
    expect(isMidiTrack(audio)).toBe(false)
    expect(isAudioTrack(audio)).toBe(true)
  })

  it('gives an audio track no instrument and a MIDI track no tuning', () => {
    const midi = createMidiTrack({ name: 'Bass', role: 'bass' })
    const audio = createAudioTrack({ name: 'Vocal' })

    expect(midi).not.toHaveProperty('tuning')
    expect(audio).not.toHaveProperty('instrument')
    // Tuning follows the song key until told otherwise.
    expect(audio.tuning.key).toBeNull()
  })

  it('rejects an audio clip placed on a MIDI track', () => {
    const song = createSong({
      tracks: [
        {
          ...createMidiTrack({ name: 'Bass', role: 'bass' }),
          clips: [createAudioClip({ assetId: 'ast_1', startTick: 0, lengthTicks: BAR })],
        } as never,
      ],
    })
    expect(() => songSchema.parse(song)).toThrow()
  })

  it('rejects a MIDI track missing its instrument', () => {
    const track = createMidiTrack({ name: 'Bass', role: 'bass' }) as Record<string, unknown>
    delete track.instrument
    expect(() => songSchema.parse(createSong({ tracks: [track as never] }))).toThrow()
  })
})

describe('resolveClipNotes', () => {
  const pattern = createPattern({
    name: 'Test',
    lengthTicks: BAR,
    notes: [note(0, 60), note(480, 62), note(960, 64)],
  })

  it('resolves notes through a pattern reference', () => {
    const clip = createClip({ startTick: 0, lengthTicks: BAR, patternId: pattern.id })
    expect(resolveClipNotes(clip, [pattern]).map((n) => n.pitch)).toEqual([60, 62, 64])
  })

  it('prefers a clip its own notes over any pattern', () => {
    const clip = createClip({ startTick: 0, lengthTicks: BAR, notes: [note(0, 72)] })
    expect(resolveClipNotes(clip, [pattern]).map((n) => n.pitch)).toEqual([72])
  })

  it('applies transpose, which is what lets one pattern serve a modulated chorus', () => {
    const clip = createClip({
      startTick: 0,
      lengthTicks: BAR,
      patternId: pattern.id,
      transpose: 5,
    })
    expect(resolveClipNotes(clip, [pattern]).map((n) => n.pitch)).toEqual([65, 67, 69])
  })

  it('scales velocity and clamps it to the valid range', () => {
    const clip = createClip({
      startTick: 0,
      lengthTicks: BAR,
      notes: [note(0, 60, 480, 0.6)],
      velocityScale: 2,
    })
    expect(resolveClipNotes(clip, [])[0].velocity).toBe(1)
  })

  it('drops notes starting past the clip edge and trims ones that overhang it', () => {
    // A half-bar clip placing a full-bar pattern: the last note is gone, and a long
    // note is cut at the boundary rather than ringing past it.
    const long = createPattern({
      name: 'Long',
      lengthTicks: BAR,
      notes: [note(0, 60, BAR), note(960, 64)],
    })
    const clip = createClip({ startTick: 0, lengthTicks: 480, patternId: long.id })
    const resolved = resolveClipNotes(clip, [long])

    expect(resolved).toHaveLength(1)
    expect(resolved[0].duration).toBe(480)
  })

  it('drops notes transposed outside the MIDI range instead of wrapping them', () => {
    const clip = createClip({
      startTick: 0,
      lengthTicks: BAR,
      notes: [note(0, 120), note(0, 60)],
      transpose: 24,
    })
    expect(resolveClipNotes(clip, []).map((n) => n.pitch)).toEqual([84])
  })

  it('resolves an empty list for a missing pattern rather than throwing', () => {
    const clip = createClip({ startTick: 0, lengthTicks: BAR, patternId: 'pat_gone' })
    expect(resolveClipNotes(clip, [])).toEqual([])
  })
})

describe('song length', () => {
  it('measures to the end of the last clip, whatever kind it is', () => {
    const song = createSong({
      tracks: [
        createMidiTrack({
          name: 'Keys',
          role: 'chords',
          clips: [createClip({ startTick: 0, lengthTicks: BAR, notes: [] })],
        }),
        createAudioTrack({
          name: 'Vocal',
          clips: [createAudioClip({ assetId: 'ast_1', startTick: BAR * 2, lengthTicks: BAR })],
        }),
      ],
    })

    expect(songLengthTicks(song)).toBe(BAR * 3)
    expect(songLengthBars(song)).toBe(3)
  })

  it('rounds a part-bar ending up to a whole bar', () => {
    const song = createSong({
      tracks: [
        createMidiTrack({
          name: 'Keys',
          role: 'chords',
          clips: [createClip({ startTick: 0, lengthTicks: 480, notes: [] })],
        }),
      ],
    })
    expect(songLengthBars(song)).toBe(1)
  })

  it('reports the demo song as eight bars', () => {
    expect(songLengthBars(demoSong())).toBe(8)
  })
})

describe('isUntouchedDemo', () => {
  it('recognises a fresh demo, even after a save and reload through the schema', () => {
    const saved = JSON.parse(JSON.stringify(demoSong()))
    expect(isUntouchedDemo(songSchema.parse(saved))).toBe(true)
  })

  it('does not match an edited demo or another song', () => {
    const edited = demoSong()
    edited.tempo = 90
    expect(isUntouchedDemo(edited)).toBe(false)
    expect(isUntouchedDemo(createSong())).toBe(false)
  })
})

describe('webDemoSong', () => {
  it('is the demo without the bass line or its pattern, and still valid', () => {
    const song = webDemoSong()
    expect(() => songSchema.parse(song)).not.toThrow()
    expect(song.tracks.map((track) => track.role)).toEqual(['drums', 'chords', 'pad'])
    expect(song.patterns.map((pattern) => pattern.name)).not.toContain('Root walk')
    expect(songLengthBars(song)).toBe(8)
  })
})
