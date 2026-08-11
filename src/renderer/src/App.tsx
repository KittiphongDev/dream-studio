import { useEffect, useRef, useState } from 'react'

import type { SongSnapshot } from '@shared/ipc'
import {
  formatPosition,
  pitchClassName,
  resolveClipNotes,
  songLengthBars,
  songLengthTicks,
  ticksPerBar,
  ticksToBar,
} from '@shared/song'
import { AudioEngine } from './audio/engine'

/**
 * M0 boot check.
 *
 * This is instrumentation, not product UI: it proves the schema parses, the main
 * process owns the document, and IPC round-trips in both directions. The designed
 * interface replaces this wholesale at M1, once the mockup is approved.
 */
export function App(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<SongSnapshot | null>(null)
  const [playing, setPlaying] = useState(false)
  const engineRef = useRef<AudioEngine | null>(null)

  useEffect(() => {
    void window.dreamstudio.song.get().then(setSnapshot)
    return window.dreamstudio.song.onChange(setSnapshot)
  }, [])

  // Keep the audio graph in step with the document, but only once the engine exists —
  // it is created on the first click, because browsers refuse to start audio without
  // a user gesture.
  useEffect(() => {
    if (snapshot && engineRef.current) engineRef.current.setSong(snapshot.song)
  }, [snapshot])

  useEffect(() => () => engineRef.current?.dispose(), [])

  async function togglePlayback(): Promise<void> {
    if (!snapshot) return

    let engine = engineRef.current
    if (!engine) {
      engine = new AudioEngine()
      engineRef.current = engine
    }

    await engine.start()

    if (engine.isPlaying) {
      engine.stop()
      setPlaying(false)
    } else {
      engine.setSong(snapshot.song)
      engine.play(0)
      setPlaying(true)
    }
  }

  if (!snapshot) return <p>Loading song…</p>

  const { song, history } = snapshot
  const noteCount = song.tracks.reduce(
    (total, track) =>
      total +
      track.clips.reduce((sum, clip) => sum + resolveClipNotes(clip, song.patterns).length, 0),
    0,
  )

  return (
    <main>
      <h1 style={{ font: '600 18px system-ui', margin: '0 0 4px' }}>{song.title}</h1>
      <p style={{ color: '#9aa0a6', margin: '0 0 20px' }}>
        {song.tempo} BPM · {song.timeSignature[0]}/{song.timeSignature[1]} ·{' '}
        {pitchClassName(song.key.root)} {song.key.scale} · {songLengthBars(song)} bars ·{' '}
        {noteCount} notes
      </p>

      <section style={{ marginBottom: 20 }}>
        {song.tracks.map((track) => (
          <div key={track.id} style={{ marginBottom: 8 }}>
            <strong>{track.name}</strong>{' '}
            <span style={{ color: '#5f6368' }}>
              {track.role} · {track.instrument.preset} · {track.volume} dB
            </span>
            <div style={{ color: '#9aa0a6' }}>
              {track.clips.map((clip) => {
                const startBar = Math.round(ticksToBar(clip.startTick, song.timeSignature))
                const bars = clip.lengthTicks / ticksPerBar(song.timeSignature)
                return (
                  <span key={clip.id} style={{ marginRight: 12 }}>
                    bar {startBar} ({bars} {bars === 1 ? 'bar' : 'bars'})
                  </span>
                )
              })}
            </div>
          </div>
        ))}
      </section>

      <section style={{ marginBottom: 20 }}>
        <button onClick={() => void togglePlayback()}>
          {playing ? 'Stop' : 'Play (starts audio)'}
        </button>
      </section>

      <section style={{ marginBottom: 20 }}>
        <button onClick={() => void window.dreamstudio.song.undo()}>Undo</button>{' '}
        <button onClick={() => void window.dreamstudio.song.redo()}>Redo</button>
        <p style={{ color: '#5f6368' }}>
          {history.length === 0
            ? 'No edits yet — nothing to undo.'
            : `${history.length} edit${history.length === 1 ? '' : 's'} in history.`}
        </p>
      </section>

      <p style={{ color: '#5f6368' }}>
        Song ends at {formatPosition(songLengthTicks(song), song.timeSignature)}
      </p>
    </main>
  )
}
