/**
 * Monophonic pitch detection, and correction of a detected pitch track.
 *
 * Uses YIN (de Cheveigné & Kawahara, 2002) rather than raw autocorrelation. Plain
 * autocorrelation reports the octave below embarrassingly often on a sung vowel,
 * because a signal correlates nearly as well with two periods of itself as with one.
 * YIN's cumulative mean normalisation is specifically what suppresses that.
 */

export interface PitchEstimate {
  hz: number
  /** 0-1. How periodic the frame was; unvoiced consonants and silence score low. */
  clarity: number
}

export interface DetectOptions {
  /**
   * Bounds on the reported pitch. These filter the *result*; they deliberately do not
   * constrain the search.
   *
   * Restricting the search instead is a trap. A tone periodic at 440 Hz is also
   * periodic at 220 and at 146.7, so a detector only allowed to look between 60 and
   * 200 Hz will confidently report 146.7 for a 440 Hz note rather than admitting the
   * note is out of range — and every frame of that take would then be tuned to the
   * wrong octave. Finding the true period first and rejecting it afterwards is the
   * only way these bounds mean what their names say.
   */
  minHz?: number
  maxHz?: number
  /** YIN's absolute threshold. Lower is stricter about what counts as pitched. */
  threshold?: number
}

const DEFAULTS = { minHz: 65, maxHz: 1100, threshold: 0.15 }

/**
 * Estimate the fundamental of a single frame.
 *
 * Returns null when the frame is not convincingly pitched, which is the honest answer
 * for silence, breath and consonants — correcting the pitch of an "s" would be worse
 * than leaving it alone.
 */
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  options: DetectOptions = {},
): PitchEstimate | null {
  const { minHz, maxHz, threshold } = { ...DEFAULTS, ...options }

  // The difference function compares the frame against itself shifted by up to `tau`
  // samples, so only half the frame can be used as the comparison window.
  const window = Math.floor(frame.length / 2)
  // Long enough to hold the lowest pitch we would ever accept; the search itself
  // starts at the shortest measurable lag, for the reason given on DetectOptions.
  const tauMax = Math.min(window - 1, Math.floor(sampleRate / minHz))

  if (tauMax <= 2) return null

  // Reject frames with no energy before doing real work: silence has no pitch, and
  // the normalisation below would divide by ~0.
  let energy = 0
  for (let i = 0; i < frame.length; i += 1) energy += frame[i] * frame[i]
  if (energy / frame.length < 1e-7) return null

  // Step 1: squared difference for every candidate lag.
  const difference = new Float32Array(tauMax + 1)
  for (let tau = 1; tau <= tauMax; tau += 1) {
    let sum = 0
    for (let i = 0; i < window; i += 1) {
      const delta = frame[i] - frame[i + tau]
      sum += delta * delta
    }
    difference[tau] = sum
  }

  // Step 2: cumulative mean normalisation. This is the step that stops the detector
  // from happily reporting an octave too low.
  const normalised = new Float32Array(tauMax + 1)
  normalised[0] = 1
  let runningSum = 0
  for (let tau = 1; tau <= tauMax; tau += 1) {
    runningSum += difference[tau]
    normalised[tau] = runningSum === 0 ? 1 : (difference[tau] * tau) / runningSum
  }

  // Step 3: take the first dip below the threshold rather than the global minimum —
  // the earliest acceptable lag is the true period, later dips are its multiples.
  let bestTau = -1
  for (let tau = 2; tau <= tauMax; tau += 1) {
    if (normalised[tau] < threshold) {
      while (tau + 1 <= tauMax && normalised[tau + 1] < normalised[tau]) tau += 1
      bestTau = tau
      break
    }
  }

  if (bestTau === -1) return null

  // Step 4: parabolic interpolation around the minimum. Without this the detector is
  // quantised to whole samples, which at 48 kHz is about 15 cents of error near the
  // top of a soprano's range — clearly audible after correction.
  const refined = parabolicMinimum(normalised, bestTau, 1, tauMax)
  const hz = sampleRate / refined

  // Now, and only now, decide whether the pitch we found is one we accept.
  if (hz < minHz || hz > maxHz) return null

  return { hz, clarity: Math.max(0, Math.min(1, 1 - normalised[bestTau])) }
}

function parabolicMinimum(
  values: Float32Array,
  index: number,
  low: number,
  high: number,
): number {
  if (index <= low || index >= high) return index

  const previous = values[index - 1]
  const current = values[index]
  const next = values[index + 1]
  const denominator = 2 * (2 * current - next - previous)

  if (denominator === 0) return index
  return index + (next - previous) / denominator
}

// ---------------------------------------------------------------------------
// Pitch tracks
// ---------------------------------------------------------------------------

export const A4_HZ = 440
export const A4_MIDI = 69

export function hzToMidi(hz: number): number {
  return A4_MIDI + 12 * Math.log2(hz / A4_HZ)
}

export function midiToHz(midi: number): number {
  return A4_HZ * Math.pow(2, (midi - A4_MIDI) / 12)
}

/** Detect pitch across a whole signal. `null` marks an unvoiced or silent frame. */
export function detectPitchTrack(
  samples: Float32Array,
  sampleRate: number,
  frameSize = 2048,
  hopSize = 256,
  options: DetectOptions = {},
): (PitchEstimate | null)[] {
  const track: (PitchEstimate | null)[] = []
  for (let start = 0; start + frameSize <= samples.length; start += hopSize) {
    track.push(detectPitch(samples.subarray(start, start + frameSize), sampleRate, options))
  }
  return track
}

export interface CorrectionOptions {
  /** Snap each frame to the nearest allowed pitch. Supplied by the caller so this
   *  module stays free of any dependency on the song document. */
  snap: (midi: number) => number
  /** 0 drifts toward the target over roughly 200 ms; 1 arrives immediately. */
  retuneSpeed: number
  /** 0 leaves the take untouched; 1 applies the full correction. */
  strength: number
  /** Seconds between frames. */
  hopSeconds: number
}

/** Slowest and fastest time constants the retune speed control maps between. */
const SLOWEST_SECONDS = 0.2
const FASTEST_SECONDS = 0.002

/**
 * Correct a detected pitch track.
 *
 * The retune speed is converted to a time constant and then to a per-frame
 * coefficient using the hop length, so the correction sounds identical whatever
 * frame rate the analysis ran at. Treating the coefficient as a bare number — the
 * obvious shortcut — makes the effect quietly change character the moment the hop
 * size does.
 *
 * Unvoiced frames pass through as null and reset the glide, so the pitch does not
 * slide across a gap between two words.
 */
export function correctPitchTrack(
  track: readonly (PitchEstimate | null)[],
  options: CorrectionOptions,
): (number | null)[] {
  const { snap, retuneSpeed, strength, hopSeconds } = options

  const clamped = Math.max(0, Math.min(1, retuneSpeed))
  // Geometric interpolation: equal slider movements make equally sized musical
  // changes, which a linear ramp between 200 ms and 2 ms does not.
  const timeConstant = SLOWEST_SECONDS * Math.pow(FASTEST_SECONDS / SLOWEST_SECONDS, clamped)
  const alpha = 1 - Math.exp(-hopSeconds / timeConstant)

  const output: (number | null)[] = []
  let glide: number | null = null

  for (const estimate of track) {
    if (!estimate) {
      output.push(null)
      glide = null
      continue
    }

    const detected = hzToMidi(estimate.hz)
    const target = snap(detected)

    glide = glide === null ? detected : glide + (target - glide) * alpha
    output.push(detected + (glide - detected) * strength)
  }

  return output
}
