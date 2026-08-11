import { useEffect, useState } from 'react'

import { PRESETS } from '@shared/instruments'
import { isMidiTrack, resolveClipNotes, songLengthBars } from '@shared/song'

import { Icon, trackColor } from '../ui/Icon'
import { useSong } from '../state/useSong'
import { useTransport } from '../state/useTransport'
import { Arrangement } from './Arrangement'
import { Transport } from './Transport'
import styles from './AppShell.module.css'

/** Regions that exist in the approved design but whose behaviour lands later. */
function Pending({ title, detail }: { title: string; detail: string }): React.JSX.Element {
  return (
    <div className={styles.pending}>
      <strong>{title}</strong>
      {detail}
    </div>
  )
}

function TitleBar({ projectPath }: { projectPath: string }): React.JSX.Element {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => window.dreamstudio.window.onMaximizedChange(setMaximized), [])

  return (
    <div className={styles.titlebar}>
      <span className={styles.wordmark}>DreamStudio</span>

      <nav className={styles.menu}>
        {['File', 'Edit', 'Track', 'View'].map((label) => (
          <button key={label} type="button" className={styles.menuItem}>
            {label}
          </button>
        ))}
      </nav>

      <span className={styles.docPath}>{projectPath}</span>

      <div className={styles.windowControls}>
        <button
          type="button"
          className={styles.windowButton}
          onClick={() => window.dreamstudio.window.minimize()}
          aria-label="Minimise"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0" y="4.5" width="10" height="1" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          className={styles.windowButton}
          onClick={() => window.dreamstudio.window.toggleMaximize()}
          aria-label={maximized ? 'Restore' : 'Maximise'}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none">
            {maximized ? (
              <>
                <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" />
                <path d="M2.5 2.5V0.5h7v7h-2" stroke="currentColor" />
              </>
            ) : (
              <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" />
            )}
          </svg>
        </button>

        <button
          type="button"
          className={`${styles.windowButton} ${styles.close}`}
          onClick={() => window.dreamstudio.window.close()}
          aria-label="Close"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  )
}

function Browser(): React.JSX.Element {
  return (
    <aside className={`${styles.panel} ${styles.left}`}>
      <div className={styles.panelHead}>Browser</div>
      <div className={styles.panelBody}>
        <div className={styles.groupLabel}>Instruments</div>
        {PRESETS.map((preset, index) => (
          <div key={preset.id} className={styles.browserItem} title={preset.description}>
            <Icon name={preset.id} color={trackColor(index)} />
            {preset.name}
          </div>
        ))}
      </div>
    </aside>
  )
}

function Editor(): React.JSX.Element {
  const [tab, setTab] = useState<'roll' | 'tune' | 'mixer'>('roll')

  const tabs = [
    { id: 'roll', label: 'Piano roll' },
    { id: 'tune', label: 'Tune' },
    { id: 'mixer', label: 'Mixer' },
  ] as const

  return (
    <section className={styles.editor}>
      <div className={styles.tabs} role="tablist">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={styles.tab}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'roll' && (
        <Pending title="Piano roll" detail="Note editing arrives with the editing milestone." />
      )}
      {tab === 'tune' && (
        <Pending
          title="Tune"
          detail="Pitch detection and correction are implemented and tested; this view needs recorded audio to show."
        />
      )}
      {tab === 'mixer' && <Pending title="Mixer" detail="Channel strips arrive with the editing milestone." />}
    </section>
  )
}

export function AppShell(): React.JSX.Element {
  const snapshot = useSong()
  const song = snapshot?.song ?? null
  const transport = useTransport(song)

  // Space toggles playback, as in every DAW. Ignored while typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return

      if (event.code === 'Space') {
        event.preventDefault()
        void transport.toggle()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [transport])

  if (!song) return <div className={styles.shell} />

  const noteCount = song.tracks.reduce(
    (total, track) =>
      total +
      (isMidiTrack(track)
        ? track.clips.reduce((sum, clip) => sum + resolveClipNotes(clip, song.patterns).length, 0)
        : 0),
    0,
  )

  return (
    <div className={styles.shell}>
      <TitleBar projectPath={song.title} />

      <Transport song={song} transport={transport} />

      <div className={styles.body}>
        <Browser />

        <div className={styles.workspace}>
          <Arrangement song={song} positionTicks={transport.positionTicks} onSeek={transport.seek} />
          <Editor />
        </div>

        <aside className={`${styles.panel} ${styles.right}`}>
          <div className={styles.panelHead}>Assistant</div>
          <Pending
            title="Not connected yet"
            detail="The tool layer and MCP server arrive next. Until then the song is edited through the document directly."
          />
        </aside>
      </div>

      <div className={styles.statusbar}>
        <span>
          <i className={styles.led} />
          MCP not connected
        </span>
        <span>{transport.ready ? '48 kHz · running' : 'Audio idle — press play to start'}</span>
        <span className={styles.statusRight}>
          <span>
            {song.tracks.length} {song.tracks.length === 1 ? 'track' : 'tracks'}
          </span>
          <span>{noteCount} notes</span>
          <span>{songLengthBars(song)} bars</span>
        </span>
      </div>
    </div>
  )
}
