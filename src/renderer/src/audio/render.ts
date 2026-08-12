import * as Tone from 'tone'

import { PPQ, isMidiTrack, resolveClipNotes, ticksToSeconds, type Song } from '@shared/song'

import { createEffectChain } from './effects'
import { createVoice } from './voices'

/**
 * Offline rendering.
 *
 * Web Audio only exists in the renderer, so bouncing happens here and the finished
 * samples are handed to the main process to write. `Tone.Offline` runs faster than
 * real time — a three-minute song renders in seconds — and produces a deterministic
 * result, unlike recording the live output.
 *
 * The graph is rebuilt inside the offline context rather than reusing the live engine:
 * nodes belong to the context that created them, and borrowing them would render
 * silence.
 */
export async function renderSongToWav(song: Song): Promise<Uint8Array> {
  const seconds = durationSeconds(song)

  const buffer = await Tone.Offline(async () => {
    const transport = Tone.getTransport()
    transport.PPQ = PPQ
    transport.bpm.value = song.tempo

    const master = new Tone.Volume(song.master.volume).toDestination()
    const masterChain = createEffectChain(song.master.effects)
    if (masterChain) {
      master.disconnect()
      master.connect(masterChain.input)
      masterChain.output.toDestination()
    }

    const anySolo = song.tracks.some((track) => track.solo)

    for (const track of song.tracks) {
      if (!isMidiTrack(track)) continue
      if (track.mute || (anySolo && !track.solo)) continue

      const voice = createVoice(track.instrument.preset, track.instrument.params)
      const panner = new Tone.Panner(track.pan)
      const volume = new Tone.Volume(track.volume)

      const effects = createEffectChain(track.effects)
      if (effects) {
        voice.output.connect(effects.input)
        effects.output.connect(panner)
      } else {
        voice.output.connect(panner)
      }
      panner.connect(volume)
      volume.connect(master)

      for (const clip of track.clips) {
        for (const note of resolveClipNotes(clip, song.patterns)) {
          const at = `${clip.startTick + note.start}i`
          transport.schedule((time) => {
            voice.trigger(note.pitch, `${note.duration}i`, time, note.velocity)
          }, at)
        }
      }
    }

    transport.start()
  }, seconds)

  return encodeWav(buffer.get() as AudioBuffer)
}

function durationSeconds(song: Song, tailSeconds = 2): number {
  let endTick = 0
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      endTick = Math.max(endTick, clip.startTick + clip.lengthTicks)
    }
  }
  return Math.max(1, ticksToSeconds(endTick, song.tempo) + tailSeconds)
}

/**
 * 16-bit PCM WAV.
 *
 * Written by hand because the browser has no encoder — `MediaRecorder` produces
 * compressed formats and cannot be fed an offline buffer. 16-bit is what every DAW
 * and every converter accepts without comment.
 */
function encodeWav(buffer: AudioBuffer): Uint8Array {
  const channels = Math.min(2, buffer.numberOfChannels)
  const frames = buffer.length
  const bytesPerSample = 2
  const blockAlign = channels * bytesPerSample
  const dataBytes = frames * blockAlign

  const output = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(output)

  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
  }

  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM header size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, buffer.sampleRate, true)
  view.setUint32(28, buffer.sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 8 * bytesPerSample, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)

  const data: Float32Array[] = []
  for (let channel = 0; channel < channels; channel += 1) {
    data.push(buffer.getChannelData(channel))
  }

  let offset = 44
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      // Clamp before scaling: a sample above 1 would otherwise wrap to full negative
      // and turn a loud passage into a burst of noise.
      const sample = Math.max(-1, Math.min(1, data[channel][frame]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += bytesPerSample
    }
  }

  return new Uint8Array(output)
}
