import * as Tone from 'tone'

import { drumVoiceFor, resolveParams } from '@shared/instruments'

/**
 * Tone.js voices for the instrument catalog.
 *
 * Everything here is synthesized. No samples means no licensing to resolve before the
 * app can make a sound, and it keeps the download small; sampled kits are an upgrade
 * we can add later behind the same interface.
 */

export interface InstrumentVoice {
  /** Connect this into the track's effect chain. */
  readonly output: Tone.ToneAudioNode
  /**
   * @param midi   note number; drum kits map it to a voice, pitched instruments play it
   * @param duration Tone time value — ticks notation, so tempo changes stay honoured
   * @param time   transport time in seconds, supplied by the scheduler
   */
  trigger(midi: number, duration: Tone.Unit.Time, time: number, velocity: number): void
  dispose(): void
}

/** Tone works in note names; the document works in MIDI numbers. */
function hz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

// ---------------------------------------------------------------------------
// Drum kit
// ---------------------------------------------------------------------------

/**
 * A composite voice that dispatches on the General MIDI drum map. Hats and snare are
 * filtered noise rather than MetalSynth: cheaper, and the softer top end suits the
 * lo-fi material this ships with.
 */
class DrumKit implements InstrumentVoice {
  readonly output = new Tone.Gain(1)

  private kick: Tone.MembraneSynth
  private snareNoise: Tone.NoiseSynth
  private snareBody: Tone.Synth
  private hat: Tone.NoiseSynth
  private openHat: Tone.NoiseSynth
  private cymbal: Tone.NoiseSynth
  private filters: Tone.Filter[] = []
  private tune: number

  constructor(params: Record<string, number>) {
    const { tune, decay, snap } = params
    this.tune = tune

    this.kick = new Tone.MembraneSynth({
      pitchDecay: 0.03,
      octaves: 6,
      envelope: { attack: 0.001, decay: decay, sustain: 0, release: 0.1 },
    })

    const snareFilter = new Tone.Filter(1600 + snap * 2400, 'bandpass')
    this.snareNoise = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.12 + snap * 0.1, sustain: 0 },
    })
    // A little pitched body under the noise keeps the snare from sounding like a hiss.
    this.snareBody = new Tone.Synth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.001, decay: 0.09, sustain: 0, release: 0.02 },
    })

    const hatFilter = new Tone.Filter(7800, 'highpass')
    this.hat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.035, sustain: 0 },
    })

    const openHatFilter = new Tone.Filter(7000, 'highpass')
    this.openHat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.34, sustain: 0 },
    })

    const cymbalFilter = new Tone.Filter(5200, 'highpass')
    this.cymbal = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.002, decay: 1.4, sustain: 0 },
    })

    this.filters = [snareFilter, hatFilter, openHatFilter, cymbalFilter]

    this.kick.connect(this.output)
    this.snareNoise.connect(snareFilter)
    this.snareBody.connect(snareFilter)
    snareFilter.connect(this.output)
    this.hat.connect(hatFilter)
    hatFilter.connect(this.output)
    this.openHat.connect(openHatFilter)
    openHatFilter.connect(this.output)
    this.cymbal.connect(cymbalFilter)
    cymbalFilter.connect(this.output)
  }

  trigger(midi: number, duration: Tone.Unit.Time, time: number, velocity: number): void {
    const voice = drumVoiceFor(midi)
    const semitones = this.tune

    switch (voice) {
      case 'kick':
        this.kick.triggerAttackRelease(hz(36 + semitones), duration, time, velocity)
        break
      case 'snare':
        this.snareNoise.triggerAttackRelease(duration, time, velocity)
        this.snareBody.triggerAttackRelease(hz(50 + semitones), '32n', time, velocity * 0.35)
        break
      case 'hihat':
        this.hat.triggerAttackRelease(duration, time, velocity)
        break
      case 'openhat':
        this.openHat.triggerAttackRelease(duration, time, velocity)
        break
      case 'crash':
      case 'ride':
        this.cymbal.triggerAttackRelease(duration, time, velocity)
        break
      default:
        // An unmapped drum note is silent rather than an error: the AI may write a
        // percussion note we don't voice yet, and dropping it beats crashing playback.
        break
    }
  }

  dispose(): void {
    this.kick.dispose()
    this.snareNoise.dispose()
    this.snareBody.dispose()
    this.hat.dispose()
    this.openHat.dispose()
    this.cymbal.dispose()
    for (const filter of this.filters) filter.dispose()
    this.output.dispose()
  }
}

// ---------------------------------------------------------------------------
// Pitched voices
// ---------------------------------------------------------------------------

/** Wraps any Tone instrument that takes (frequency, duration, time, velocity). */
class PitchedVoice implements InstrumentVoice {
  constructor(
    readonly output: Tone.ToneAudioNode,
    private readonly synth: {
      triggerAttackRelease(
        note: Tone.Unit.Frequency,
        duration: Tone.Unit.Time,
        time?: Tone.Unit.Time,
        velocity?: number,
      ): unknown
      dispose(): unknown
    },
    private readonly extra: Tone.ToneAudioNode[] = [],
  ) {}

  trigger(midi: number, duration: Tone.Unit.Time, time: number, velocity: number): void {
    this.synth.triggerAttackRelease(hz(midi), duration, time, velocity)
  }

  dispose(): void {
    this.synth.dispose()
    for (const node of this.extra) node.dispose()
    if (this.output !== (this.synth as unknown as Tone.ToneAudioNode)) this.output.dispose()
  }
}

function createAnalogBass(p: Record<string, number>): InstrumentVoice {
  const synth = new Tone.MonoSynth({
    oscillator: { type: 'sawtooth' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
    filter: { Q: p.resonance, type: 'lowpass', rolloff: -24 },
    filterEnvelope: {
      attack: 0.008,
      decay: 0.22,
      sustain: 0.35,
      release: 0.6,
      baseFrequency: p.cutoff,
      octaves: 2.4,
    },
    portamento: p.glide,
  })
  return new PitchedVoice(synth, synth)
}

function createRhodes(p: Record<string, number>): InstrumentVoice {
  // FM with a low harmonicity ratio is the classic Rhodes approximation: a bell-like
  // attack over a sine body.
  const synth = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: 2,
    modulationIndex: 4 + p.brightness * 12,
    oscillator: { type: 'sine' },
    modulation: { type: 'sine' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
    modulationEnvelope: { attack: 0.002, decay: 0.35, sustain: 0.05, release: 0.4 },
  })
  synth.maxPolyphony = 16
  return new PitchedVoice(synth, synth)
}

function createWarmPad(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(p.cutoff, 'lowpass')
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 3, spread: p.detune },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 12
  synth.connect(filter)
  return new PitchedVoice(filter, synth, [])
}

function createPluckLead(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(800 + p.tone * 9000, 'lowpass')
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8
  synth.connect(filter)
  return new PitchedVoice(filter, synth, [])
}

/** Noise through a filter that sweeps on every hit — a riser or a downlifter depending
 *  on whether sweepTo is above or below sweepFrom. */
class NoiseSweep implements InstrumentVoice {
  readonly output = new Tone.Gain(1)
  private synth: Tone.NoiseSynth
  private filter: Tone.Filter

  constructor(private readonly p: Record<string, number>) {
    this.filter = new Tone.Filter(p.sweepFrom, 'bandpass')
    this.filter.Q.value = 2
    this.synth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: p.attack, decay: 0.1, sustain: 1, release: p.release },
    })
    this.synth.connect(this.filter)
    this.filter.connect(this.output)
  }

  trigger(_midi: number, duration: Tone.Unit.Time, time: number, velocity: number): void {
    const seconds = Tone.Time(duration).toSeconds()
    this.filter.frequency.cancelScheduledValues(time)
    this.filter.frequency.setValueAtTime(this.p.sweepFrom, time)
    this.filter.frequency.exponentialRampToValueAtTime(this.p.sweepTo, time + seconds)
    this.synth.triggerAttackRelease(duration, time, velocity)
  }

  dispose(): void {
    this.synth.dispose()
    this.filter.dispose()
    this.output.dispose()
  }
}

// ---------------------------------------------------------------------------

/** Builds the voice for a preset, falling back to a plain pad if the id is unknown so
 *  an unrecognised preset degrades to silence-free playback rather than a crash. */
export function createVoice(presetId: string, params: Record<string, number>): InstrumentVoice {
  const p = resolveParams(presetId, params)

  switch (presetId) {
    case 'drum-kit':
      return new DrumKit(p)
    case 'analog-bass':
      return createAnalogBass(p)
    case 'rhodes':
      return createRhodes(p)
    case 'pluck-lead':
      return createPluckLead(p)
    case 'noise-sweep':
      return new NoiseSweep(p)
    case 'warm-pad':
    default:
      return createWarmPad(resolveParams('warm-pad', params))
  }
}
