import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'

import {
  createAudioTrack,
  createClip,
  createMidiTrack,
  createPattern,
  createSong,
  pitchToMidi,
  PPQ,
} from '../../shared/song'
// Fixture data, deliberately not re-exported from the barrel.
import { demoSong } from '../../shared/song/demo'
import { songToMidi } from './midi'

/** Parse the export back with an independent reader — the only honest check that the
 *  bytes are a valid MIDI file rather than merely something we produced. */
function roundTrip(song: Parameters<typeof songToMidi>[0]): Midi {
  return new Midi(songToMidi(song))
}

describe('MIDI export', () => {
  it('writes a file another reader can parse', () => {
    const midi = roundTrip(demoSong())
    expect(midi.tracks.length).toBeGreaterThan(0)
  })

  it('preserves tempo and time signature', () => {
    const midi = roundTrip(demoSong())

    // MIDI stores tempo as integer microseconds per quarter note, so most BPM values
    // are not exactly representable — 88 round-trips as 88.0000234. That is a
    // property of the format, not a defect, and the error is far below anything
    // audible; the tolerance here is deliberately loose enough to allow it.
    expect(midi.header.tempos[0].bpm).toBeCloseTo(88, 3)
    expect(midi.header.timeSignatures[0].timeSignature).toEqual([4, 4])
  })

  it('names tracks so a DAW shows something meaningful', () => {
    const names = roundTrip(demoSong()).tracks.map((track) => track.name)
    expect(names).toContain('Drums')
    expect(names).toContain('Rhodes')
  })

  it('puts drums on the percussion channel', () => {
    const drums = roundTrip(demoSong()).tracks.find((track) => track.name === 'Drums')
    // Channel 9 is General MIDI percussion; anywhere else and the kit comes back as
    // a piano part.
    expect(drums?.channel).toBe(9)
  })

  it('places notes at the right time after the PPQ rescale', () => {
    const pattern = createPattern({
      name: 'One note per bar',
      lengthTicks: PPQ * 4 * 2,
      notes: [
        { start: 0, pitch: pitchToMidi('C4'), duration: PPQ, velocity: 0.8 },
        { start: PPQ * 4, pitch: pitchToMidi('E4'), duration: PPQ, velocity: 0.8 },
      ],
    })

    const song = createSong({
      tempo: 120,
      patterns: [pattern],
      tracks: [
        createMidiTrack({
          name: 'Keys',
          role: 'chords',
          clips: [createClip({ startTick: 0, lengthTicks: PPQ * 8, patternId: pattern.id })],
        }),
      ],
    })

    const track = roundTrip(song).tracks[0]
    // At 120 BPM a bar is two seconds, whatever PPQ the file happens to use.
    expect(track.notes[0].time).toBeCloseTo(0, 3)
    expect(track.notes[1].time).toBeCloseTo(2, 3)
    expect(track.notes[0].durationTicks).toBeGreaterThan(0)
  })

  it('exports every note in the song', () => {
    const midi = roundTrip(demoSong())
    const total = midi.tracks.reduce((sum, track) => sum + track.notes.length, 0)
    expect(total).toBe(148)
  })

  it('skips audio tracks, which MIDI has nowhere to put', () => {
    const song = createSong({
      tracks: [
        createMidiTrack({ name: 'Keys', role: 'chords' }),
        createAudioTrack({ name: 'Vocal' }),
      ],
    })
    expect(roundTrip(song).tracks).toHaveLength(1)
  })
})
