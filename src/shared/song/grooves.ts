import type { Note } from './schema'
import { PPQ, ticksPerBar, type TimeSignature } from './time'

/**
 * Drum grooves.
 *
 * These exist so the AI never has to write drum notes by hand. Asking a language model
 * for raw General MIDI note numbers on a sixteenth grid produces something that is
 * rhythmically plausible and subtly wrong; asking it for "boom-bap, two bars, medium
 * intensity" produces something that grooves. The model is good at choosing a style
 * and bad at arithmetic, so the arithmetic lives here.
 */

// General MIDI drum map.
const KICK = 36
const SNARE = 38
const CLOSED_HAT = 42
const OPEN_HAT = 46

export type GrooveStyle = 'four-on-the-floor' | 'boom-bap' | 'trap' | 'rock' | 'half-time'

interface GrooveContext {
  /** Ticks from the start of the bar. */
  bar: number
  barTicks: number
  beat: number
  /** 0-1, controls hat density and ghost notes rather than loudness. */
  intensity: number
  push: (offset: number, pitch: number, velocity: number, duration?: number) => void
}

type GrooveBuilder = (ctx: GrooveContext) => void

const GROOVES: Record<GrooveStyle, GrooveBuilder> = {
  'four-on-the-floor': ({ beat, intensity, push }) => {
    for (let i = 0; i < 4; i += 1) push(i * beat, KICK, 0.95)
    push(beat, SNARE, 0.75)
    push(beat * 3, SNARE, 0.75)
    // Offbeat open hats are the defining feature; density follows intensity.
    for (let i = 0; i < 4; i += 1) {
      push(i * beat + beat / 2, OPEN_HAT, 0.4 + intensity * 0.25)
    }
  },

  'boom-bap': ({ beat, intensity, push }) => {
    push(0, KICK, 0.95)
    push(beat * 1.5, KICK, 0.7)
    push(beat, SNARE, 0.85)
    push(beat * 3, SNARE, 0.85)
    // Eighth-note hats, accented on the beat so it swings rather than ticks.
    for (let i = 0; i < 8; i += 1) {
      push(i * (beat / 2), CLOSED_HAT, i % 2 === 0 ? 0.5 : 0.32)
    }
    if (intensity > 0.6) push(beat * 2.75, SNARE, 0.28) // ghost note
  },

  trap: ({ beat, intensity, push }) => {
    push(0, KICK, 0.95)
    push(beat * 1.75, KICK, 0.85)
    push(beat * 2.5, KICK, 0.8)
    push(beat * 2, SNARE, 0.9)
    // Rolls are what make it trap: subdivision rises steeply with intensity.
    const division = intensity > 0.75 ? 8 : intensity > 0.4 ? 4 : 2
    const step = beat / division
    for (let i = 0; i < 4 * division; i += 1) {
      push(i * step, CLOSED_HAT, i % division === 0 ? 0.55 : 0.3)
    }
  },

  rock: ({ beat, intensity, push }) => {
    push(0, KICK, 0.95)
    push(beat * 2, KICK, 0.9)
    push(beat, SNARE, 0.9)
    push(beat * 3, SNARE, 0.9)
    const step = intensity > 0.5 ? beat / 2 : beat
    for (let t = 0; t < beat * 4; t += step) {
      push(t, CLOSED_HAT, t % beat === 0 ? 0.55 : 0.35)
    }
  },

  'half-time': ({ beat, intensity, push }) => {
    // The snare lands once, on beat 3 — that displacement is the whole feel.
    push(0, KICK, 0.95)
    push(beat * 2.5, KICK, 0.7)
    push(beat * 2, SNARE, 0.9)
    for (let i = 0; i < 8; i += 1) {
      push(i * (beat / 2), CLOSED_HAT, i % 2 === 0 ? 0.45 : 0.28)
    }
    if (intensity > 0.6) push(beat * 3.5, CLOSED_HAT, 0.35)
  },
}

export function buildGroove(
  style: GrooveStyle,
  bars: number,
  intensity: number,
  timeSignature: TimeSignature = [4, 4],
): Note[] {
  const barTicks = ticksPerBar(timeSignature)
  const beat = PPQ
  const notes: Note[] = []

  for (let bar = 0; bar < bars; bar += 1) {
    const offset = bar * barTicks

    GROOVES[style]({
      bar,
      barTicks,
      beat,
      intensity,
      push: (at, pitch, velocity, duration = 120) => {
        const start = offset + Math.round(at)
        // A groove written for 4/4 can overrun a shorter bar; drop what doesn't fit
        // rather than letting it bleed into the next one.
        if (at >= barTicks) return
        notes.push({ start, pitch, duration, velocity })
      },
    })
  }

  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
}
