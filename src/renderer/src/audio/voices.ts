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
  /** Release every sounding voice now. Called when the transport stops, so a pad with
   *  a three-second release doesn't keep playing after the user hits pause. */
  silence(): void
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

  silence(): void {
    // Percussion is one-shot and decays on its own, but a note triggered a
    // millisecond before the stop would otherwise still speak.
    this.kick.triggerRelease()
    this.snareNoise.triggerRelease()
    this.snareBody.triggerRelease()
    this.hat.triggerRelease()
    this.openHat.triggerRelease()
    this.cymbal.triggerRelease()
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
    /** Supplied by each factory, which knows whether it built a polyphonic synth
     *  (releaseAll) or a monophonic one (triggerRelease). */
    private readonly stopAll: () => void,
    private readonly extra: Tone.ToneAudioNode[] = [],
  ) {}

  trigger(midi: number, duration: Tone.Unit.Time, time: number, velocity: number): void {
    this.synth.triggerAttackRelease(hz(midi), duration, time, velocity)
  }

  silence(): void {
    this.stopAll()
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
  return new PitchedVoice(synth, synth, () => synth.triggerRelease())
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
  synth.maxPolyphony = 8
  return new PitchedVoice(synth, synth, () => synth.releaseAll())
}

function createWarmPad(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(p.cutoff, 'lowpass')
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 3, spread: p.detune },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8
  synth.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [])
}

function createPluckLead(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(800 + p.tone * 9000, 'lowpass')
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8
  synth.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [])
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

  silence(): void {
    this.synth.triggerRelease()
  }

  dispose(): void {
    this.synth.dispose()
    this.filter.dispose()
    this.output.dispose()
  }
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

function createGrandPiano(p: Record<string, number>): InstrumentVoice {
  // Two detuned partials through a lowpass: a struck string is inharmonic and loses
  // its top end as it decays, which a single oscillator cannot suggest.
  const filter = new Tone.Filter(1200 + p.brightness * 8000, 'lowpass')
  const synth = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: 3.01,
    modulationIndex: 6 + p.brightness * 10,
    oscillator: { type: 'triangle' },
    modulation: { type: 'sine' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
    modulationEnvelope: { attack: 0.001, decay: 0.6, sustain: 0.02, release: 0.4 },
  })
  // Ten voices is a two-handed chord with the sustain pedal down. Twenty-four was
  // headroom nothing ever used, and unused voices still cost allocation.
  synth.maxPolyphony = 10
  synth.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [])
}

function createElectricOrgan(p: Record<string, number>): InstrumentVoice {
  const distortion = new Tone.Distortion(p.drive * 0.6)
  const tremolo = new Tone.Tremolo(5.2, p.vibrato).start()

  // Flat envelope with no decay is what makes an organ an organ.
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsine', count: 3, spread: 14 },
    envelope: {
      attack: 0.005,
      decay: 0.05 + p.percussion * 0.3,
      sustain: 1 - p.percussion * 0.25,
      release: 0.12,
    },
  })
  synth.maxPolyphony = 8
  synth.connect(distortion)
  distortion.connect(tremolo)
  return new PitchedVoice(tremolo, synth, () => synth.releaseAll(), [distortion])
}

function createCelesta(p: Record<string, number>): InstrumentVoice {
  const synth = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: 4.5,
    modulationIndex: 8 + p.brightness * 14,
    oscillator: { type: 'sine' },
    modulation: { type: 'sine' },
    envelope: { attack: 0.001, decay: p.decay, sustain: 0, release: p.decay * 0.5 },
    modulationEnvelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.2 },
  })
  synth.maxPolyphony = 8
  return new PitchedVoice(synth, synth, () => synth.releaseAll())
}

// ---------------------------------------------------------------------------
// Plucked strings
// ---------------------------------------------------------------------------

/**
 * Guitars and harp use Karplus-Strong (`Tone.PluckSynth`) rather than an oscillator.
 * Physically modelling a plucked string gives the natural decay and slight
 * inharmonicity that make it read as a *string* — subtractive synthesis of the same
 * note reads as a synth imitating one.
 *
 * PluckSynth is monophonic, so a small round-robin pool provides polyphony; without
 * it a strummed chord would cut itself off to one note.
 */
class PluckedPool implements InstrumentVoice {
  readonly output: Tone.ToneAudioNode
  private voices: Tone.PluckSynth[] = []
  private extra: Tone.ToneAudioNode[] = []
  private next = 0

  constructor(
    count: number,
    options: { attackNoise: number; dampening: number; resonance: number },
    tail?: Tone.ToneAudioNode,
    tailNodes: Tone.ToneAudioNode[] = [],
  ) {
    const input = tail ?? new Tone.Gain(1)
    this.output = tail ? tail : input
    this.extra = tail ? tailNodes : [input]

    for (let i = 0; i < count; i += 1) {
      const pluck = new Tone.PluckSynth(options)
      pluck.connect(tail ?? input)
      this.voices.push(pluck)
    }
  }

  // `duration` is unused by design: a plucked string has no gate to hold, so it rings
  // for as long as its dampening allows regardless of the written note length.
  trigger(midi: number, _duration: Tone.Unit.Time, time: number, velocity: number): void {
    const voice = this.voices[this.next]
    this.next = (this.next + 1) % this.voices.length
    voice.triggerAttack(hz(midi), time)
    voice.volume.setValueAtTime(Tone.gainToDb(Math.max(0.05, velocity)), time)
  }

  silence(): void {
    // Nothing to release — the model decays on its own and has no gate.
  }

  dispose(): void {
    for (const voice of this.voices) voice.dispose()
    for (const node of this.extra) node.dispose()
  }
}

function createAcousticGuitar(p: Record<string, number>): InstrumentVoice {
  const body = new Tone.Filter(400 + p.brightness * 4000, 'lowpass')
  return new PluckedPool(
    8,
    { attackNoise: 0.4 + p.pluck * 2.5, dampening: 1200 + (1 - p.damping) * 5000, resonance: 0.92 },
    body,
    [body],
  )
}

function createElectricGuitar(p: Record<string, number>): InstrumentVoice {
  const distortion = new Tone.Distortion(p.drive * 0.8)
  const tone = new Tone.Filter(600 + p.tone * 6000, 'lowpass')
  distortion.connect(tone)
  return new PluckedPool(
    8,
    { attackNoise: 1.2, dampening: 2000 + (1 - p.damping) * 6000, resonance: 0.97 },
    tone,
    [distortion, tone],
  )
}

function createHarp(p: Record<string, number>): InstrumentVoice {
  const body = new Tone.Filter(800 + p.brightness * 5000, 'lowpass')
  return new PluckedPool(
    12,
    { attackNoise: 0.6, dampening: 3000 + (1 - p.damping) * 6000, resonance: 0.96 },
    body,
    [body],
  )
}

// ---------------------------------------------------------------------------
// Bowed, wind and brass
// ---------------------------------------------------------------------------

function createStrings(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(p.cutoff, 'lowpass')
  // Three detuned saws, not five. Every extra oscillator is multiplied by the
  // polyphony and paid for on the main thread each time a voice is allocated; past
  // three the ensemble widens very little and the cost keeps climbing.
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 3, spread: p.detune },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8
  synth.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [])
}

function createSoloViolin(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter(900 + p.brightness * 6000, 'lowpass')
  const vibrato = new Tone.Vibrato(5.5, p.vibrato * 0.4)
  const synth = new Tone.Synth({
    oscillator: { type: 'sawtooth' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.connect(filter)
  filter.connect(vibrato)
  return new PitchedVoice(vibrato, synth, () => synth.triggerRelease(), [filter])
}

function createBrass(p: Record<string, number>): InstrumentVoice {
  const distortion = new Tone.Distortion(p.drive * 0.4)
  const filter = new Tone.Filter(700 + p.brightness * 5000, 'lowpass')
  // The filter envelope opening after the amp envelope is what gives brass its bloom.
  const synth = new Tone.PolySynth(Tone.MonoSynth, {
    oscillator: { type: 'sawtooth' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
    filterEnvelope: {
      attack: p.attack * 2.5,
      decay: 0.4,
      sustain: 0.7,
      release: 0.6,
      baseFrequency: 300,
      octaves: 3,
    },
  })
  synth.maxPolyphony = 8
  synth.connect(distortion)
  distortion.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [distortion])
}

function createFlute(p: Record<string, number>): InstrumentVoice {
  const out = new Tone.Gain(1)
  const vibrato = new Tone.Vibrato(5, p.vibrato * 0.25)

  const synth = new Tone.Synth({
    oscillator: { type: 'sine' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })

  // Breath noise on the attack — a flute without it sounds like a test tone.
  const breathFilter = new Tone.Filter(2400, 'bandpass')
  const breath = new Tone.NoiseSynth({
    noise: { type: 'pink' },
    envelope: { attack: p.attack, decay: 0.25, sustain: 0.04 * p.breath, release: 0.3 },
  })
  breath.volume.value = Tone.gainToDb(Math.max(0.001, p.breath * 0.35))

  synth.connect(vibrato)
  vibrato.connect(out)
  breath.connect(breathFilter)
  breathFilter.connect(out)

  return {
    output: out,
    trigger(midi, duration, time, velocity) {
      synth.triggerAttackRelease(hz(midi), duration, time, velocity)
      breath.triggerAttackRelease(duration, time, velocity * 0.8)
    },
    silence() {
      synth.triggerRelease()
      breath.triggerRelease()
    },
    dispose() {
      synth.dispose()
      breath.dispose()
      breathFilter.dispose()
      vibrato.dispose()
      out.dispose()
    },
  }
}

// ---------------------------------------------------------------------------
// Synths
// ---------------------------------------------------------------------------

function createSuperSaw(p: Record<string, number>): InstrumentVoice {
  const filter = new Tone.Filter({ frequency: p.cutoff, type: 'lowpass', Q: p.resonance })
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 4, spread: p.detune },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8
  synth.connect(filter)
  return new PitchedVoice(filter, synth, () => synth.releaseAll(), [])
}

function createSubBass(p: Record<string, number>): InstrumentVoice {
  const distortion = new Tone.Distortion(p.drive * 0.5)
  const synth = new Tone.MonoSynth({
    oscillator: { type: 'sine' },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
    filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 1, release: 0.4, baseFrequency: 120, octaves: 1 },
  })
  synth.connect(distortion)
  return new PitchedVoice(distortion, synth, () => synth.triggerRelease(), [])
}

function createFmBell(p: Record<string, number>): InstrumentVoice {
  const synth = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: p.harmonicity,
    modulationIndex: 6 + p.brightness * 18,
    oscillator: { type: 'sine' },
    modulation: { type: 'sine' },
    envelope: { attack: 0.002, decay: p.decay, sustain: 0, release: p.decay * 0.6 },
    modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0, release: 0.3 },
  })
  synth.maxPolyphony = 8
  return new PitchedVoice(synth, synth, () => synth.releaseAll())
}

function createChoir(p: Record<string, number>): InstrumentVoice {
  // Two peaking filters approximate vowel formants — the cheapest way to make an
  // oscillator read as a voice rather than a pad.
  const first = new Tone.Filter({ frequency: 500 + p.vowel * 400, type: 'bandpass', Q: 1.6 })
  const second = new Tone.Filter({ frequency: 1200 + p.vowel * 1400, type: 'bandpass', Q: 1.2 })
  const mix = new Tone.Gain(1)

  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 4, spread: 18 },
    envelope: { attack: p.attack, decay: p.decay, sustain: p.sustain, release: p.release },
  })
  synth.maxPolyphony = 8

  synth.connect(first)
  synth.connect(second)
  first.connect(mix)
  second.connect(mix)

  const breath = new Tone.Noise('pink').start()
  const breathGain = new Tone.Gain(p.breath * 0.05)
  breath.connect(breathGain)
  breathGain.connect(mix)

  return {
    output: mix,
    trigger: (midi, duration, time, velocity) =>
      synth.triggerAttackRelease(hz(midi), duration, time, velocity),
    silence: () => synth.releaseAll(),
    dispose() {
      synth.dispose()
      first.dispose()
      second.dispose()
      breath.dispose()
      breathGain.dispose()
      mix.dispose()
    },
  }
}

function createMarimba(p: Record<string, number>): InstrumentVoice {
  const synth = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: 4,
    modulationIndex: 3 + p.brightness * 6,
    oscillator: { type: 'sine' },
    modulation: { type: 'triangle' },
    envelope: { attack: 0.001, decay: p.decay, sustain: 0, release: p.decay * 0.4 },
    modulationEnvelope: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.1 },
  })
  synth.maxPolyphony = 10
  return new PitchedVoice(synth, synth, () => synth.releaseAll())
}

// ---------------------------------------------------------------------------

/** Builds the voice for a preset, falling back to a plain pad if the id is unknown so
 *  an unrecognised preset degrades to silence-free playback rather than a crash. */
export function createVoice(presetId: string, params: Record<string, number>): InstrumentVoice {
  const p = resolveParams(presetId, params)

  switch (presetId) {
    case 'drum-kit':
      return new DrumKit(p)
    case 'electronic-kit':
      return new DrumKit({ ...p, snap: p.snap })
    case 'analog-bass':
      return createAnalogBass(p)
    case 'sub-bass':
      return createSubBass(p)
    case 'rhodes':
      return createRhodes(p)
    case 'grand-piano':
      return createGrandPiano(p)
    case 'electric-organ':
      return createElectricOrgan(p)
    case 'celesta':
      return createCelesta(p)
    case 'acoustic-guitar':
      return createAcousticGuitar(p)
    case 'electric-guitar':
      return createElectricGuitar(p)
    case 'harp':
      return createHarp(p)
    case 'strings':
      return createStrings(p)
    case 'solo-violin':
      return createSoloViolin(p)
    case 'brass':
      return createBrass(p)
    case 'flute':
      return createFlute(p)
    case 'super-saw':
      return createSuperSaw(p)
    case 'fm-bell':
      return createFmBell(p)
    case 'choir':
      return createChoir(p)
    case 'marimba':
      return createMarimba(p)
    case 'pluck-lead':
      return createPluckLead(p)
    case 'noise-sweep':
      return new NoiseSweep(p)
    case 'warm-pad':
    default:
      return createWarmPad(resolveParams('warm-pad', params))
  }
}
