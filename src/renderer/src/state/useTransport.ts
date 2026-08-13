import { useCallback, useEffect, useRef, useState } from 'react'

import type { Song } from '@shared/song'

import { AudioEngine } from '../audio/engine'

export interface Transport {
  playing: boolean
  looping: boolean
  setLooping: (looping: boolean) => void
  /**
   * Playhead position in ticks, read on demand.
   *
   * Deliberately NOT React state. Tone's scheduler shares the main thread with React,
   * so re-rendering the arrangement sixty times a second starves it and notes stop
   * being dispatched — the playhead glides on while the music drops out. Components
   * that display the position subscribe and update only themselves.
   */
  getPosition: () => number
  subscribePosition: (listener: (ticks: number) => void) => () => void
  /** Whether the audio context has been unlocked by a user gesture yet. */
  ready: boolean
  toggle: () => Promise<void>
  stop: () => void
  seek: (tick: number) => void
}

/**
 * Owns the audio engine and the playhead.
 *
 * The engine is created lazily on the first play, because browsers — including the
 * one inside Electron — refuse to start an audio context outside a user gesture.
 * Everything before that point is silent by design rather than by accident.
 *
 * The position is polled on an animation frame rather than pushed from the engine:
 * the transport advances continuously, so there is no event to subscribe to, and
 * repainting faster than the display refreshes would be wasted work.
 */
export function useTransport(song: Song | null): Transport {
  const engineRef = useRef<AudioEngine | null>(null)
  const frameRef = useRef<number>(0)

  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)

  // The playhead, kept outside React entirely. See `Transport.getPosition`.
  const positionRef = useRef(0)
  const listenersRef = useRef(new Set<(ticks: number) => void>())

  const emitPosition = useCallback((ticks: number) => {
    positionRef.current = ticks
    for (const listener of listenersRef.current) listener(ticks)
  }, [])

  const getPosition = useCallback(() => positionRef.current, [])

  const subscribePosition = useCallback((listener: (ticks: number) => void) => {
    listenersRef.current.add(listener)
    return () => {
      listenersRef.current.delete(listener)
    }
  }, [])

  // Looping on by default: while writing an eight-bar idea you almost always want it
  // to come round again rather than stopping.
  const [looping, setLoopingState] = useState(true)

  // Keep the audio graph in step with the document, but only once the engine exists.
  useEffect(() => {
    if (song && engineRef.current) engineRef.current.setSong(song)
  }, [song])

  useEffect(() => {
    return () => {
      cancelAnimationFrame(frameRef.current)
      engineRef.current?.dispose()
      engineRef.current = null
    }
  }, [])

  const followPlayhead = useCallback(() => {
    const engine = engineRef.current
    if (!engine) return

    emitPosition(engine.positionTicks)

    if (engine.isPlaying) {
      frameRef.current = requestAnimationFrame(followPlayhead)
    } else {
      setPlaying(false)
    }
  }, [emitPosition])

  const toggle = useCallback(async () => {
    if (!song) return

    let engine = engineRef.current
    if (!engine) {
      engine = new AudioEngine()
      engineRef.current = engine
      // The smoke test reads the engine's rebuild counters to prove that moving a
      // fader doesn't tear down the audio graph. Nothing in the app reads this.
      ;(window as unknown as { __dreamstudioEngine?: AudioEngine }).__dreamstudioEngine = engine
    }

    await engine.start()
    setReady(true)

    if (engine.isPlaying) {
      engine.pause()
      cancelAnimationFrame(frameRef.current)
      setPlaying(false)
      return
    }

    engine.setSong(song)
    engine.setLoop(looping)
    engine.play()
    setPlaying(true)
    frameRef.current = requestAnimationFrame(followPlayhead)
  }, [song, followPlayhead])

  const stop = useCallback(() => {
    engineRef.current?.stop()
    cancelAnimationFrame(frameRef.current)
    setPlaying(false)
    emitPosition(0)
  }, [emitPosition])

  const seek = useCallback(
    (tick: number) => {
      engineRef.current?.seek(tick)
      emitPosition(tick)
    },
    [emitPosition],
  )

  const setLooping = useCallback((next: boolean) => {
    setLoopingState(next)
    engineRef.current?.setLoop(next)
  }, [])

  return { playing, looping, setLooping, getPosition, subscribePosition, ready, toggle, stop, seek }
}
