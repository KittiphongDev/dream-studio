import { describe, expect, it } from 'vitest'

import { snapMidiToScale } from '../song/theory'
import type { Key } from '../song/schema'
import {
  correctPitchTrack,
  detectPitch,
  detectPitchTrack,
  hzToMidi,
  midiToHz,
  type PitchEstimate,
} from './pitch'

const SAMPLE_RATE = 48000
const F_MINOR: Key = { root: 5, scale: 'minor' }

/** A vowel-like tone: a fundamental plus decaying harmonics, which is much harder to
 *  detect than a pure sine and far closer to a real voice. */
function tone(hz: number, seconds: number, harmonics = 5): Float32Array {
  const samples = new Float32Array(Math.floor(SAMPLE_RATE * seconds))
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / SAMPLE_RATE
    let value = 0
    for (let h = 1; h <= harmonics; h += 1) {
      value += Math.sin(2 * Math.PI * hz * h * t) / h
    }
    samples[i] = value * 0.3
  }
  return samples
}

function noise(seconds: number): Float32Array {
  const samples = new Float32Array(Math.floor(SAMPLE_RATE * seconds))
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1
  return samples
}

describe('detectPitch', () => {
  it.each([
    ['A2', 110],
    ['A3', 220],
    ['A4', 440],
    ['C5', 523.25],
    ['A5', 880],
  ])('finds %s at %d Hz within a cent or two', (_name, hz) => {
    const result = detectPitch(tone(hz, 0.1).subarray(0, 4096), SAMPLE_RATE)
    expect(result).not.toBeNull()
    // A cent is 1/100 of a semitone; 5 cents is comfortably inaudible.
    expect(Math.abs(hzToMidi(result!.hz) - hzToMidi(hz))).toBeLessThan(0.05)
  })

  it('does not report the octave below, which is autocorrelation\'s classic failure', () => {
    // A rich harmonic tone is exactly where naive autocorrelation halves the pitch.
    const result = detectPitch(tone(220, 0.1, 12).subarray(0, 4096), SAMPLE_RATE)
    expect(result).not.toBeNull()
    expect(result!.hz).toBeGreaterThan(200)
    expect(result!.hz).toBeLessThan(240)
  })

  it('reports high clarity for a steady tone', () => {
    const result = detectPitch(tone(440, 0.1).subarray(0, 4096), SAMPLE_RATE)
    expect(result!.clarity).toBeGreaterThan(0.8)
  })

  it('returns null for silence rather than inventing a pitch', () => {
    expect(detectPitch(new Float32Array(4096), SAMPLE_RATE)).toBeNull()
  })

  it('returns null or low clarity for noise', () => {
    const result = detectPitch(noise(0.1).subarray(0, 4096), SAMPLE_RATE)
    if (result !== null) expect(result.clarity).toBeLessThan(0.6)
  })

  it('returns null outside the configured range', () => {
    // 440 Hz is real, but excluded by these bounds.
    const result = detectPitch(tone(440, 0.1).subarray(0, 4096), SAMPLE_RATE, {
      minHz: 60,
      maxHz: 200,
    })
    expect(result).toBeNull()
  })
})

describe('hz and MIDI', () => {
  it('anchors A4 at MIDI 69', () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 10)
    expect(midiToHz(69)).toBeCloseTo(440, 10)
  })

  it('round-trips', () => {
    for (const midi of [21, 60, 69, 100, 127]) {
      expect(hzToMidi(midiToHz(midi))).toBeCloseTo(midi, 10)
    }
  })
})

describe('detectPitchTrack', () => {
  it('produces one estimate per hop', () => {
    const track = detectPitchTrack(tone(440, 0.25), SAMPLE_RATE, 2048, 512)
    const expected = Math.floor((SAMPLE_RATE * 0.25 - 2048) / 512) + 1
    expect(track).toHaveLength(expected)
    expect(track.every((frame) => frame !== null)).toBe(true)
  })
})

describe('correctPitchTrack', () => {
  const snap = (midi: number): number => snapMidiToScale(midi, F_MINOR)
  const hopSeconds = 256 / SAMPLE_RATE

  /** A steady note 40 cents flat of C4 (MIDI 60), which is in F minor. */
  function flatTrack(frames = 200, offset = -0.4): PitchEstimate[] {
    return Array.from({ length: frames }, () => ({
      hz: midiToHz(60 + offset),
      clarity: 0.95,
    }))
  }

  it('leaves the take untouched at zero strength', () => {
    const corrected = correctPitchTrack(flatTrack(), {
      snap,
      retuneSpeed: 1,
      strength: 0,
      hopSeconds,
    })
    for (const value of corrected) expect(value).toBeCloseTo(59.6, 6)
  })

  it('pulls a flat note onto pitch at full strength', () => {
    const corrected = correctPitchTrack(flatTrack(), {
      snap,
      retuneSpeed: 1,
      strength: 1,
      hopSeconds,
    })
    expect(corrected.at(-1)).toBeCloseTo(60, 3)
  })

  it('arrives faster at higher retune speeds', () => {
    const settings = { snap, strength: 1, hopSeconds }
    const slow = correctPitchTrack(flatTrack(), { ...settings, retuneSpeed: 0 })
    const fast = correctPitchTrack(flatTrack(), { ...settings, retuneSpeed: 1 })

    // Ten frames in, the fast setting should be far closer to the target.
    const slowError = Math.abs(slow[10]! - 60)
    const fastError = Math.abs(fast[10]! - 60)
    expect(fastError).toBeLessThan(slowError)
  })

  it('is frame-rate independent — the same speed sounds the same at any hop size', () => {
    const settings = { snap, retuneSpeed: 0.5, strength: 1 }

    const coarse = correctPitchTrack(flatTrack(100), { ...settings, hopSeconds: 0.01 })
    // Half the hop, twice the frames: the same amount of elapsed time.
    const fine = correctPitchTrack(flatTrack(200), { ...settings, hopSeconds: 0.005 })

    // Both after 0.5 s of audio.
    expect(coarse[50]!).toBeCloseTo(fine[100]!, 2)
  })

  it('snaps to the scale, not to the nearest semitone', () => {
    // MIDI 61 is Db4 — in F minor. MIDI 62 is D natural, which is not.
    const track: PitchEstimate[] = Array.from({ length: 200 }, () => ({
      hz: midiToHz(62.1),
      clarity: 0.95,
    }))
    const corrected = correctPitchTrack(track, {
      snap,
      retuneSpeed: 1,
      strength: 1,
      hopSeconds,
    })
    // Pulled to Eb4 (63), the nearest note actually in the key.
    expect(corrected.at(-1)).toBeCloseTo(63, 2)
  })

  it('passes unvoiced frames through and does not glide across the gap', () => {
    const track: (PitchEstimate | null)[] = [
      ...flatTrack(50),
      ...Array.from({ length: 20 }, () => null),
      ...flatTrack(50, 0.4),
    ]

    const corrected = correctPitchTrack(track, {
      snap,
      retuneSpeed: 0,
      strength: 1,
      hopSeconds,
    })

    expect(corrected.slice(50, 70).every((value) => value === null)).toBe(true)
    // The first frame after the gap starts from the newly detected pitch rather than
    // continuing the glide from before the silence.
    expect(corrected[70]).toBeCloseTo(60.4, 2)
  })
})
