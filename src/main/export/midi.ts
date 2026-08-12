import { Midi } from '@tonejs/midi'

import {
  PPQ,
  isMidiTrack,
  midiToPitch,
  resolveClipNotes,
  ticksToSeconds,
  type Song,
} from '../../shared/song'

/**
 * MIDI export.
 *
 * Runs in the main process because it is pure data — no audio context needed. The
 * document already stores ticks at PPQ 480 and pitch as MIDI numbers, so this is
 * mostly a re-labelling exercise rather than a conversion.
 *
 * Audio tracks are skipped: a MIDI file has nowhere to put a recording.
 */
export function songToMidi(song: Song): Uint8Array {
  const midi = new Midi()
  midi.header.setTempo(song.tempo)
  midi.header.timeSignatures.push({
    ticks: 0,
    timeSignature: [song.timeSignature[0], song.timeSignature[1]],
  })

  // @tonejs/midi exposes ppq read-only, so ticks are rescaled from the document's
  // PPQ to the file's instead. Doing this rather than writing raw ticks is what keeps
  // exported notes on the beat in whatever DAW opens them.
  const scale = midi.header.ppq / PPQ

  for (const track of song.tracks) {
    if (!isMidiTrack(track)) continue

    const midiTrack = midi.addTrack()
    midiTrack.name = track.name

    // Channel 10 (index 9) is percussion by convention; putting drums anywhere else
    // makes them come back as a piano part in most DAWs.
    midiTrack.channel = track.role === 'drums' ? 9 : midi.tracks.length - 1

    for (const clip of track.clips) {
      for (const note of resolveClipNotes(clip, song.patterns)) {
        midiTrack.addNote({
          name: midiToPitch(note.pitch),
          ticks: Math.round((clip.startTick + note.start) * scale),
          durationTicks: Math.max(1, Math.round(note.duration * scale)),
          velocity: note.velocity,
        })
      }
    }
  }

  return midi.toArray()
}

/** How long the song runs, for sizing an audio render. */
export function songDurationSeconds(song: Song, tailSeconds = 2): number {
  let endTick = 0
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      endTick = Math.max(endTick, clip.startTick + clip.lengthTicks)
    }
  }
  // The tail lets reverb and long releases finish rather than being cut off.
  return ticksToSeconds(endTick, song.tempo) + tailSeconds
}
