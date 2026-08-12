/**
 * Coalesce a continuous gesture down to one update per animation frame.
 *
 * `pointermove` fires as fast as the mouse reports — 125 Hz on an ordinary mouse, up
 * to 1000 Hz on a gaming one — and every update from a fader or knob costs a clone of
 * the song document, a full schema validation and an IPC round trip. The screen only
 * redraws 60 times a second, so anything past that is work nobody can see.
 *
 * The most recent value always wins, and it is never dropped: a move that arrives
 * after the frame is scheduled replaces the pending arguments rather than queueing
 * behind them, so the gesture ends on the value the user actually let go at.
 */
export function rafThrottle<T extends unknown[]>(fn: (...args: T) => void): (...args: T) => void {
  let pending: T | null = null
  let frame = 0

  return (...args: T) => {
    pending = args
    if (frame !== 0) return

    frame = requestAnimationFrame(() => {
      frame = 0
      const latest = pending
      pending = null
      if (latest) fn(...latest)
    })
  }
}
