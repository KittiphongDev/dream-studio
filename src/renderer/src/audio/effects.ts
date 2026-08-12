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

    case 'fade':
      // A plain gain node; the envelope is scheduled by the engine, which is the only
      // thing that knows where the song starts and ends.
      return new Tone.Gain(1)
  }
}

/**
 * Apply an effect's parameters to a node that already exists.
 *
 * This is the difference between a usable effects panel and an unusable one. Rebuilding
 * the node instead would be simpler, but `Tone.Reverb` generates its impulse response
 * by running an offline render — so a reverb rebuilt on every pointermove of a wet
 * slider starves the audio thread and the whole mix drops out. Only a change of effect
 * *type* or order should ever cost a rebuild.
 *
 * The caller guarantees `node` was built from an effect of the same type.
 */
export function updateEffect(node: Tone.ToneAudioNode, effect: Effect): void {
  switch (effect.type) {
    case 'reverb': {
      const reverb = node as Tone.Reverb
      reverb.wet.value = effect.wet
      // Decay and pre-delay each trigger a fresh impulse response, so they are only
      // touched on a real change — otherwise every wet tweak pays for an offline render.
      if (reverb.decay !== effect.decay) reverb.decay = effect.decay
      if (reverb.preDelay !== effect.preDelay) reverb.preDelay = effect.preDelay
      break
    }

    case 'delay': {
      const delay = node as Tone.FeedbackDelay
      delay.wet.value = effect.wet
      delay.delayTime.value = `${effect.delayTicks}i`
      delay.feedback.value = effect.feedback
      break
    }

    case 'chorus': {
      const chorus = node as Tone.Chorus
      chorus.wet.value = effect.wet
      chorus.frequency.value = effect.frequency
      chorus.depth = effect.depth
      break
    }

    case 'distortion': {
      const distortion = node as Tone.Distortion
      distortion.wet.value = effect.wet
      distortion.distortion = effect.amount
      break
    }

    case 'filter': {
      const filter = node as Tone.Filter
      filter.type = effect.filterType
      filter.frequency.value = effect.frequency
      filter.Q.value = effect.resonance
      break
    }

    case 'compressor': {
      const compressor = node as Tone.Compressor
      compressor.threshold.value = effect.threshold
      compressor.ratio.value = effect.ratio
      compressor.attack.value = effect.attack
      compressor.release.value = effect.release
      break
    }

    case 'fade':
      // Nothing to set: the envelope is scheduled by the engine on play, since only it
      // knows where the song starts and ends.
      break
  }
}

/** Schedule a fade's envelope against the song timeline. Called by the engine on play,
 *  because a fade is anchored to song position rather than to each note. */
export function scheduleFade(
  node: Tone.ToneAudioNode,
  effect: Extract<Effect, { type: 'fade' }>,
  songSeconds: number,
): void {
  const gain = (node as Tone.Gain).gain
  if (!gain) return

  const now = Tone.now()
  gain.cancelScheduledValues(now)

  if (effect.fadeIn > 0) {
    gain.setValueAtTime(0, now)
    gain.linearRampToValueAtTime(1, now + effect.fadeIn)
  } else {
    gain.setValueAtTime(1, now)
  }

  if (effect.fadeOut > 0 && songSeconds > effect.fadeOut) {
    gain.setValueAtTime(1, now + songSeconds - effect.fadeOut)
    gain.linearRampToValueAtTime(0, now + songSeconds)
  }
}

/** Chain a list of effects and return the head and tail so a caller can splice the
 *  whole run into a signal path. Returns null when there are no effects.
 *
 *  `nodes` is index-aligned with the effects array, which is what lets the engine
 *  find a fade's gain node to schedule its envelope. */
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
