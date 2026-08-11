import * as Tone from 'tone'

import {
  PPQ,
  isMidiTrack,
  resolveClipNotes,
  songLengthTicks,
  type MidiTrack,
  type Song,
} from '@shared/song'

import { createEffectChain } from './effects'
import { createVoice, type InstrumentVoice } from './voices'

interface ScheduledNote {
  time: string
  pitch: number
  duration: string
  velocity: number
}

interface TrackChain {
  voice: InstrumentVoice
  panner: Tone.Panner
  volume: Tone.Volume
  /** Separate from volume so mute and solo never fight the user's fader position. */
  gate: Tone.Gain
  effectNodes: Tone.ToneAudioNode[]
  part: Tone.Part<ScheduledNote> | null
  /** Identity of the audio graph this chain was built for. Rebuilt only when it
   *  changes, so adjusting a fader mid-playback doesn't tear down the instrument. */
  signature: string
}

/**
 * Turns a song document into sound.
 *
 * Lives in the renderer because Web Audio does. The main process owns the document and
 * pushes it here; this class owns nothing but the audio graph, and is rebuilt from the
 * document rather than mutated alongside it.
 */
export class AudioEngine {
  private started = false
  private chains = new Map<string, TrackChain>()
  private master: Tone.Volume
  private masterEffects: Tone.ToneAudioNode[] = []
  private masterSignature = ''
  private song: Song | null = null

  constructor() {
    this.master = new Tone.Volume(0).toDestination()
    // Set before anything is scheduled: a Part created while the transport is still
    // at Tone's default resolution would place every note at the wrong time.
    Tone.getTransport().PPQ = PPQ
  }

  /**
   * Browsers refuse to start audio without a user gesture, so this must be called
   * from a click or keypress. Everything else is safe to call before it.
   */
  async start(): Promise<void> {
    if (this.started) return
    await Tone.start()
    this.started = true
  }

  get isStarted(): boolean {
    return this.started
  }

  /** Transport position in document ticks. */
  get positionTicks(): number {
    return Tone.getTransport().ticks
  }

  get isPlaying(): boolean {
    return Tone.getTransport().state === 'started'
  }

  // -------------------------------------------------------------------------
  // Graph
  // -------------------------------------------------------------------------

  /** What the instrument and effect graph is made of. Mixer values are excluded on
   *  purpose: those are applied in place and must not trigger a rebuild. */
  private static signatureOf(track: MidiTrack): string {
    return JSON.stringify([track.instrument, track.effects])
  }

  setSong(song: Song): void {
    this.song = song
    Tone.getTransport().bpm.value = song.tempo

    const masterSignature = JSON.stringify(song.master.effects)
    if (masterSignature !== this.masterSignature) {
      for (const node of this.masterEffects) node.dispose()
      this.masterEffects = []

      const chain = createEffectChain(song.master.effects)
      this.master.disconnect()
      if (chain) {
        this.master.connect(chain.input)
        chain.output.toDestination()
        this.masterEffects = chain.nodes
      } else {
        this.master.toDestination()
      }
      this.masterSignature = masterSignature
    }
    this.master.volume.value = song.master.volume

    // Drop tracks that no longer exist.
    for (const [id, chain] of this.chains) {
      if (!song.tracks.some((track) => track.id === id)) {
        this.disposeChain(chain)
        this.chains.delete(id)
      }
    }

    const anySolo = song.tracks.some((track) => track.solo)

    for (const track of song.tracks) {
      // Audio tracks need decoded buffers from the project folder, which arrives with
      // the recording and import work. They are skipped rather than half-played.
      if (!isMidiTrack(track)) continue

      const signature = AudioEngine.signatureOf(track)
      let chain = this.chains.get(track.id)

      if (chain && chain.signature !== signature) {
        this.disposeChain(chain)
        this.chains.delete(track.id)
        chain = undefined
      }

      if (!chain) {
        chain = this.buildChain(track, signature)
        this.chains.set(track.id, chain)
      }

      // Applied in place every time — cheap, and never interrupts playback.
      chain.volume.volume.value = track.volume
      chain.panner.pan.value = track.pan
      chain.gate.gain.value = track.mute || (anySolo && !track.solo) ? 0 : 1

      this.scheduleTrack(track, chain, song)
    }
  }

  private buildChain(track: MidiTrack, signature: string): TrackChain {
    const voice = createVoice(track.instrument.preset, track.instrument.params)
    const panner = new Tone.Panner(track.pan)
    const volume = new Tone.Volume(track.volume)
    const gate = new Tone.Gain(1)

    const effects = createEffectChain(track.effects)
    if (effects) {
      voice.output.connect(effects.input)
      effects.output.connect(panner)
    } else {
      voice.output.connect(panner)
    }
    panner.connect(volume)
    volume.connect(gate)
    gate.connect(this.master)

    return {
      voice,
      panner,
      volume,
      gate,
      effectNodes: effects ? effects.nodes : [],
      part: null,
      signature,
    }
  }

  private disposeChain(chain: TrackChain): void {
    chain.part?.dispose()
    chain.voice.dispose()
    for (const node of chain.effectNodes) node.dispose()
    chain.panner.dispose()
    chain.volume.dispose()
    chain.gate.dispose()
  }

  /**
   * Flatten a track's clips into absolute-time events.
   *
   * Times and durations are ticks notation rather than seconds so Tone resolves them
   * against the transport's current tempo — the song stays in time if the tempo moves.
   */
  private scheduleTrack(track: MidiTrack, chain: TrackChain, song: Song): void {
    chain.part?.dispose()

    const events: ScheduledNote[] = []
    for (const clip of track.clips) {
      for (const note of resolveClipNotes(clip, song.patterns)) {
        events.push({
          time: `${clip.startTick + note.start}i`,
          pitch: note.pitch,
          duration: `${note.duration}i`,
          velocity: note.velocity,
        })
      }
    }

    const part = new Tone.Part<ScheduledNote>((time, event) => {
      chain.voice.trigger(event.pitch, event.duration, time, event.velocity)
    }, events)

    part.start(0)
    chain.part = part
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  play(fromTick?: number): void {
    const transport = Tone.getTransport()
    if (fromTick !== undefined) transport.ticks = fromTick

    if (this.song) {
      const end = songLengthTicks(this.song)
      transport.loopStart = 0
      transport.loopEnd = `${end}i`
      transport.loop = this.loopEnabled
    }

    transport.start()
  }

  stop(): void {
    Tone.getTransport().stop()
    Tone.getTransport().ticks = 0
  }

  pause(): void {
    Tone.getTransport().pause()
  }

  private loopEnabled = true

  setLoop(enabled: boolean): void {
    this.loopEnabled = enabled
    Tone.getTransport().loop = enabled
  }

  seek(tick: number): void {
    Tone.getTransport().ticks = tick
  }

  dispose(): void {
    Tone.getTransport().stop()
    for (const chain of this.chains.values()) this.disposeChain(chain)
    this.chains.clear()
    for (const node of this.masterEffects) node.dispose()
    this.master.dispose()
  }
}
