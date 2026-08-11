import * as Tone from 'tone'

import type { Effect } from '@shared/song'

/**
 * Builds a Tone node for each effect in the schema.
 *
 * Delay time is stored in ticks and handed to Tone in ticks notation rather than
 * being converted to seconds here, so a tempo change keeps the delay in time instead
 * of drifting into a flam.
 */
export function createEffect(effect: Effect): Tone.ToneAudioNode {
  switch (effect.type) {
    case 'reverb':
      // Tone generates the impulse response asynchronously; it stays silent for a
      // moment after construction rather than blocking the graph.
      return new Tone.Reverb({
        decay: effect.decay,
        preDelay: effect.preDelay,
        wet: effect.wet,
      })

    case 'delay':
      return new Tone.FeedbackDelay({
        delayTime: `${effect.delayTicks}i`,
        feedback: effect.feedback,
        wet: effect.wet,
      })

    case 'chorus': {
      const chorus = new Tone.Chorus({
        frequency: effect.frequency,
        depth: effect.depth,
        delayTime: 3.5,
        wet: effect.wet,
      })
      // Chorus needs its LFO started or it sits still and does nothing audible.
      chorus.start()
      return chorus
    }

    case 'distortion':
      return new Tone.Distortion({ distortion: effect.amount, wet: effect.wet })

    case 'filter':
      return new Tone.Filter({
        frequency: effect.frequency,
        type: effect.filterType,
        Q: effect.resonance,
        rolloff: -24,
      })

    case 'compressor':
      return new Tone.Compressor({
        threshold: effect.threshold,
        ratio: effect.ratio,
        attack: effect.attack,
        release: effect.release,
      })
  }
}

/** Chain a list of effects and return the head and tail so a caller can splice the
 *  whole run into a signal path. Returns null when there are no effects. */
export function createEffectChain(
  effects: readonly Effect[],
): { input: Tone.ToneAudioNode; output: Tone.ToneAudioNode; nodes: Tone.ToneAudioNode[] } | null {
  if (effects.length === 0) return null

  const nodes = effects.map(createEffect)
  for (let i = 0; i < nodes.length - 1; i += 1) {
    nodes[i].connect(nodes[i + 1])
  }

  return { input: nodes[0], output: nodes[nodes.length - 1], nodes }
}
