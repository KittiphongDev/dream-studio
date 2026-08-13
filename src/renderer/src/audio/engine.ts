import * as Tone from 'tone'

import {
  PPQ,
  isMidiTrack,
  resolveClipNotes,
  songLengthTicks,
  ticksPerBar,
  ticksToSeconds,
  type MidiTrack,
  type Song,
} from '@shared/song'

import { createEffectChain, scheduleFade, updateEffect } from './effects'
import { createVoice, type InstrumentVoice } from './voices'

interface ScheduledNote {
  time: string
  pitch: number
  duration: string
  velocity: number
}

interface TrackChain {
  voice: InstrumentVoice
  /**
   * A stable node the voice feeds into.
   *
   * Without it, swapping the instrument would mean re-wiring — and therefore
   * rebuilding — the effect chain behind it, and vice versa. The extra gain node buys
   * the ability to replace either half alone.
   */
  head: Tone.Gain
  panner: Tone.Panner
  volume: Tone.Volume
  /** Separate from volume so mute and solo never fight the user's fader position. */
  gate: Tone.Gain
  effectNodes: Tone.ToneAudioNode[]
  part: Tone.Part<ScheduledNote> | null
  /** Read at trigger time rather than baked into the scheduled events, so transposing
   *  a track costs nothing and never interrupts playback. */
  transpose: number

  // Three separate identities, because they have three very different rebuild costs
  // and almost never change together. Collapsing them into one signature meant a
  // reverb-wet slider tore down the instrument and a fader move re-scheduled every
  // note in the song — see `setSong`.
  /** Instrument preset and parameters. Changing it rebuilds the voice only. */
  instrumentSignature: string
  /** Effect *types*, in order. Parameters are applied in place and are not in here. */
  effectsSignature: string
  /** Clip placement and note content. Changing it re-schedules the Part. */
  notesSignature: string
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
  /** Sits after the master so playback can be silenced without touching the user's
   *  fader. Fading this rather than stopping the context is what makes pause both
   *  instant and click-free. */
  private cut: Tone.Gain
  /**
   * Catches the sum of every track before it reaches the speakers.
   *
   * Tracks are mixed by addition, so six of them peaking near unity produce a signal
   * well above it; Web Audio's destination hard-clips that into buzzing distortion.
   * A limiter is the difference between a busy arrangement sounding loud and it
   * sounding broken. -1 dBFS leaves headroom for the encoder on export.
   */
  private limiter: Tone.Limiter
  private masterEffects: Tone.ToneAudioNode[] = []
  private masterSignature = ''
  private song: Song | null = null

  /**
   * Counts of the three expensive rebuilds, so a test can assert that ordinary edits
   * don't trigger them.
   *
   * This is here because the failure it guards against is invisible: rebuilding a
   * reverb or re-scheduling a Part on every pointer move doesn't throw, doesn't warn,
   * and doesn't look wrong on screen — it just starves the audio thread until the
   * sound cuts out. A counter is the only cheap way to prove it isn't happening.
   */
  readonly stats = {
    voiceRebuilds: 0,
    effectRebuilds: 0,
    reschedules: 0,
    /**
     * Note callbacks the transport has actually fired.
     *
     * Tone schedules ahead on the *main thread*. If React janks that thread for longer
     * than the lookahead, the scheduler misses its window and the notes in it never
     * sound — silently. Comparing this against the notes the document says should have
     * played in a span of time is the only direct measurement of "the audio is
     * breaking up" that doesn't involve listening to it.
     */
    notesTriggered: 0,
  }

  constructor() {
    this.limiter = new Tone.Limiter(-1).toDestination()
    this.cut = new Tone.Gain(1)
    this.cut.connect(this.limiter)
    this.master = new Tone.Volume(0)
    this.master.connect(this.cut)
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
    await AudioEngine.ensureWorkingClock()
    this.started = true
  }

  /**
   * Make sure Tone's scheduler has a clock that actually ticks.
   *
   * Tone drives note dispatch from a Ticker backed by a Web Worker built from a
   * `blob:` URL. In a packaged Electron app the renderer is loaded from `file://`,
   * which is an opaque origin, and constructing that worker fails. Tone does not
   * recover: the Ticker never fires, so no scheduled event is ever dispatched.
   *
   * The failure is silent and deeply confusing, because `Transport.ticks` is derived
   * from the audio context's own clock rather than from the Ticker — so the playhead
   * sweeps across the arrangement at exactly the right tempo while nothing plays. It
   * also only reproduces in a built app; under `npm run dev` the renderer is served
   * over http, where the worker constructs fine.
   *
   * Falling back to the timeout-driven clock costs some immunity to main-thread jank,
   * which the wider lookahead buys back.
   */
  private static async ensureWorkingClock(): Promise<void> {
    // `getContext` is typed as the base class, which has no clock settings — only the
    // realtime `Context` does, and an offline render legitimately has neither.
    const context = Tone.getContext()
    if (!(context instanceof Tone.Context)) return
    if (context.clockSource !== 'worker') return

    let usable = false
    try {
      const url = URL.createObjectURL(
        new Blob(['self.onmessage=function(){self.postMessage(1)}'], { type: 'text/javascript' }),
      )
      const worker = new Worker(url)
      usable = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 1000)
        worker.onmessage = (): void => {
          clearTimeout(timer)
          resolve(true)
        }
        worker.onerror = (): void => {
          clearTimeout(timer)
          resolve(false)
        }
        worker.postMessage(0)
      })
      worker.terminate()
      URL.revokeObjectURL(url)
    } catch {
      usable = false
    }

    if (!usable) {
      context.clockSource = 'timeout'
      // Half a second of runway. The timeout clock shares this thread with React, and
      // a stall longer than the lookahead is a dropped note — measured stalls reach
      // ~170ms, so 200ms left no margin at all. The cost is half a second of latency
      // between pressing play and hearing sound, which for a sequencer nobody notices;
      // it would matter only for live playing, which this does not yet do.
      context.lookAhead = 0.5
      context.updateInterval = 0.05
      console.warn('Web Workers unavailable; Tone is using its timeout clock.')
    }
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

  /** What the engine currently holds, for the smoke test to assert against. Reading
   *  the private graph is the only way to tell "scheduled nothing" apart from
   *  "scheduled correctly but never fired". */
  /**
   * Diagnostic: schedule a bare Part with nothing of ours in it.
   *
   * Distinguishes "Tone cannot fire scheduled events in this environment" from "our
   * events are built wrong", which is otherwise guesswork.
   */
  debugProbe = { fired: 0, raw: 0, part: null as Tone.Part | null }

  debugStartProbe(): void {
    this.debugProbe.part?.dispose()
    this.debugProbe.fired = 0
    this.debugProbe.raw = 0

    const part = new Tone.Part(() => {
      this.debugProbe.fired += 1
    }, [{ time: '0i' }, { time: '480i' }, { time: '960i' }, { time: '1440i' }])
    part.start(0)
    this.debugProbe.part = part

    // Straight onto the transport, bypassing Part entirely. Tells apart "Part is not
    // handing its events to the transport" from "the transport is not dispatching".
    const transport = Tone.getTransport()
    for (const at of ['0i', '480i', '960i', '1440i']) {
      transport.schedule(() => {
        this.debugProbe.raw += 1
      }, at)
    }
  }

  /** Drop every scheduled note while leaving the DOM and the graph untouched, so a
   *  measurement can tell rendering cost apart from synthesis cost. */
  debugSilenceParts(): void {
    for (const chain of this.chains.values()) {
      chain.part?.dispose()
      chain.part = null
      // Cleared so the next setSong sees a changed signature and schedules again.
      chain.notesSignature = ''
    }
  }

  debugRestoreParts(): void {
    if (this.song) this.setSong(this.song)
  }

  debugSummary(): Record<string, string | number> {
    let parts = 0
    let events = 0
    const states: string[] = []
    for (const chain of this.chains.values()) {
      if (chain.part) {
        parts += 1
        events += chain.part.length
        states.push(chain.part.state)
      }
    }
    const transport = Tone.getTransport()
    const context = Tone.getContext()
    return {
      chains: this.chains.size,
      parts,
      events,
      partStates: states.join(','),
      loopEnd: String(transport.loopEnd),
      loop: String(transport.loop),
      transportState: transport.state,
      contextState: Tone.getContext().state,
      clockSource: context instanceof Tone.Context ? String(context.clockSource) : 'n/a',
      lookAhead: Number(context.lookAhead),
      updateInterval: context instanceof Tone.Context ? context.updateInterval : -1,
      ppq: transport.PPQ,
      bpm: transport.bpm.value,
    }
  }

  // -------------------------------------------------------------------------
  // Graph
  // -------------------------------------------------------------------------

  /**
   * What the *structure* of the effect chain is: types and order, never parameters.
   *
   * Parameters are applied in place by `updateEffect`, which is what stops a reverb
   * slider from regenerating an impulse response on every pointermove.
   */
  private static effectsSignatureOf(track: MidiTrack): string {
    return track.effects.map((effect) => effect.type).join('|')
  }

  /**
   * What the scheduled notes are made of.
   *
   * Only clips and the patterns they reference — deliberately not volume, pan, mute,
   * instrument or effects, none of which change a single note's time or pitch. This is
   * the check that keeps a fader drag from disposing and rebuilding a Part holding
   * thousands of events while the transport is running.
   */
  private static notesSignatureOf(track: MidiTrack, song: Song): string {
    const referenced = new Set<string>()
    for (const clip of track.clips) {
      if (clip.patternId) referenced.add(clip.patternId)
    }

    return JSON.stringify([
      track.clips,
      song.patterns.filter((pattern) => referenced.has(pattern.id)),
    ])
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
        chain.output.connect(this.cut)
        this.masterEffects = chain.nodes
      } else {
        this.master.connect(this.cut)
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

      let chain = this.chains.get(track.id)
      if (!chain) {
        chain = this.buildChain(track)
        this.chains.set(track.id, chain)
      }

      // Each of the three below is guarded by its own signature, so an edit pays only
      // for what it actually changed. Everything outside them is applied in place.
      const instrumentSignature = JSON.stringify(track.instrument)
      if (chain.instrumentSignature !== instrumentSignature) {
        this.replaceVoice(chain, track)
        chain.instrumentSignature = instrumentSignature
      }

      const effectsSignature = AudioEngine.effectsSignatureOf(track)
      if (chain.effectsSignature !== effectsSignature) {
        this.replaceEffects(chain, track)
        chain.effectsSignature = effectsSignature
      } else {
        // Same effects in the same order: retune them rather than rebuild them.
        track.effects.forEach((effect, index) => {
          const node = chain.effectNodes[index]
          if (node) updateEffect(node, effect)
        })
      }

      const notesSignature = AudioEngine.notesSignatureOf(track, song)
      if (chain.notesSignature !== notesSignature) {
        this.scheduleTrack(track, chain, song)
        chain.notesSignature = notesSignature
      }

      // Applied in place every time — cheap, and never interrupts playback.
      chain.volume.volume.value = track.volume
      chain.panner.pan.value = track.pan
      chain.gate.gain.value = track.mute || (anySolo && !track.solo) ? 0 : 1
      chain.transpose = track.transpose
    }
  }

  /**
   * Build the fixed part of a track's signal path.
   *
   * The voice and the effects are attached separately, by `replaceVoice` and
   * `replaceEffects`, so that either can later be swapped without disturbing the other
   * or the mixer nodes downstream.
   */
  private buildChain(track: MidiTrack): TrackChain {
    const head = new Tone.Gain(1)
    const panner = new Tone.Panner(track.pan)
    const volume = new Tone.Volume(track.volume)
    const gate = new Tone.Gain(1)

    head.connect(panner)
    panner.connect(volume)
    volume.connect(gate)
    gate.connect(this.master)

    const chain: TrackChain = {
      voice: createVoice(track.instrument.preset, track.instrument.params),
      head,
      panner,
      volume,
      gate,
      effectNodes: [],
      part: null,
      transpose: track.transpose,
      // Left empty so the caller's signature checks all fire once and wire everything
      // up. Seeding them here would mean duplicating the build logic.
      instrumentSignature: '',
      effectsSignature: '',
      notesSignature: '',
    }

    chain.voice.output.connect(head)
    return chain
  }

  /** Swap the instrument, leaving the effect chain and the scheduled notes intact. */
  private replaceVoice(chain: TrackChain, track: MidiTrack): void {
    this.stats.voiceRebuilds += 1
    chain.voice.silence()
    chain.voice.dispose()
    chain.voice = createVoice(track.instrument.preset, track.instrument.params)
    chain.voice.output.connect(chain.head)
  }

  /** Rebuild the effect chain, leaving the instrument and the scheduled notes intact. */
  private replaceEffects(chain: TrackChain, track: MidiTrack): void {
    this.stats.effectRebuilds += 1
    chain.head.disconnect()
    for (const node of chain.effectNodes) node.dispose()

    const effects = createEffectChain(track.effects)
    if (effects) {
      chain.head.connect(effects.input)
      effects.output.connect(chain.panner)
      chain.effectNodes = effects.nodes
    } else {
      chain.head.connect(chain.panner)
      chain.effectNodes = []
    }
  }

  private disposeChain(chain: TrackChain): void {
    chain.part?.dispose()
    chain.voice.dispose()
    for (const node of chain.effectNodes) node.dispose()
    chain.head.dispose()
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
    this.stats.reschedules += 1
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
      // Transpose is read from the chain here rather than folded into `event.pitch`
      // above, so changing a track's pitch never invalidates the schedule.
      this.stats.notesTriggered += 1
      const pitch = event.pitch + chain.transpose
      if (pitch < 0 || pitch > 127) return
      chain.voice.trigger(pitch, event.duration, time, event.velocity)
    }, events)

    part.start(0)
    chain.part = part
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  /**
   * Stop every sounding voice at once.
   *
   * Pausing the transport only stops *scheduling*; notes already triggered keep
   * running through their release envelopes, so a pad with a three-second release
   * carries on playing well after the user hits pause. Releasing each voice fixes the
   * tail, and a 15 ms fade on the way out covers the moment before the releases take
   * effect — short enough to read as instant, long enough not to click.
   */
  private silenceNow(): void {
    const now = Tone.now()

    this.cut.gain.cancelScheduledValues(now)
    this.cut.gain.setValueAtTime(this.cut.gain.value, now)
    this.cut.gain.linearRampToValueAtTime(0, now + 0.015)

    for (const chain of this.chains.values()) chain.voice.silence()
  }

  /**
   * Sound the notes that should already be ringing at a given position.
   *
   * A sequencer only fires note *events*, so starting in the middle of a held chord
   * plays nothing until the next onset — the music appears to start late. Playing the
   * remainder of any note spanning the playhead is what makes starting mid-bar sound
   * like the song rather than like silence.
   */
  private soundHeldNotes(atTick: number): void {
    if (!this.song) return

    const anySolo = this.song.tracks.some((track) => track.solo)

    for (const track of this.song.tracks) {
      if (!isMidiTrack(track)) continue
      if (track.mute || (anySolo && !track.solo)) continue

      const chain = this.chains.get(track.id)
      if (!chain) continue

      for (const clip of track.clips) {
        if (atTick < clip.startTick || atTick >= clip.startTick + clip.lengthTicks) continue

        for (const note of resolveClipNotes(clip, this.song.patterns)) {
          const start = clip.startTick + note.start
          const end = start + note.duration

          // Strictly inside: a note starting exactly here is already scheduled, and
          // triggering it too would double it.
          if (start >= atTick || end <= atTick) continue

          const pitch = note.pitch + chain.transpose
          if (pitch < 0 || pitch > 127) continue
          chain.voice.trigger(pitch, `${end - atTick}i`, Tone.now(), note.velocity)
        }
      }
    }
  }

  play(fromTick?: number): void {
    const transport = Tone.getTransport()
    if (fromTick !== undefined) transport.ticks = fromTick

    // Restore audibility here rather than on a timer after the fade — a timer could
    // reopen the output while a long release was still ringing.
    const now = Tone.now()
    this.cut.gain.cancelScheduledValues(now)
    this.cut.gain.setValueAtTime(this.cut.gain.value, now)
    this.cut.gain.linearRampToValueAtTime(1, now + 0.01)

    if (this.song) {
      // A song with nothing arranged in it has zero content length, and a loop from 0
      // to 0 pins the transport at the start: press play on a new project and the
      // playhead simply never moves. Fall back to the room the arrangement provides,
      // and refuse to loop at all if even that is empty.
      const content = songLengthTicks(this.song)
      const room = this.song.lengthBars * ticksPerBar(this.song.timeSignature)
      const end = content > 0 ? content : room

      if (end > 0) {
        transport.loopStart = 0
        transport.loopEnd = `${end}i`
        transport.loop = this.loopEnabled
      } else {
        transport.loop = false
      }
    }

    transport.start()
    this.soundHeldNotes(transport.ticks)
    this.scheduleFades()
  }

  /** Fades are anchored to song time, so their envelopes are laid down at play. */
  private scheduleFades(): void {
    if (!this.song) return
    const seconds = ticksToSeconds(songLengthTicks(this.song), this.song.tempo)

    for (const track of this.song.tracks) {
      const chain = this.chains.get(track.id)
      if (!chain) continue

      track.effects.forEach((effect, index) => {
        if (effect.type === 'fade') scheduleFade(chain.effectNodes[index], effect, seconds)
      })
    }
  }

  stop(): void {
    Tone.getTransport().stop()
    Tone.getTransport().ticks = 0
    this.silenceNow()
  }

  pause(): void {
    Tone.getTransport().pause()
    this.silenceNow()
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
    this.cut.dispose()
    this.limiter.dispose()
  }
}
