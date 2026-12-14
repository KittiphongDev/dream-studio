import { useEffect, useState } from 'react'

import type { ProjectState } from '@shared/ipc'
import {
  isMidiTrack,
  resolveClipNotes,
  songLengthBars,
  songLengthTicks,
  type Song,
} from '@shared/song'

import { edits } from '../state/edits'
import { shortcutFor, useShortcuts } from '../state/shortcuts'
import { DialogHost } from '../ui/Dialog'
import { useSong } from '../state/useSong'
import { useTransport } from '../state/useTransport'
import { Arrangement, type ToolMode } from './Arrangement'
import { Assistant } from './Assistant'
import { Browser } from './Browser'
import { Instrument } from './Instrument'
import { Mixer } from './Mixer'
import { PianoRoll } from './PianoRoll'
import { Shortcuts } from './Shortcuts'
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

function TitleBar(): React.JSX.Element {
  const [maximized, setMaximized] = useState(false)
  const [project, setProject] = useState<ProjectState | null>(null)

  useEffect(() => window.dreamstudio.window.onMaximizedChange(setMaximized), [])

  useEffect(() => {
    void window.dreamstudio.project.state().then(setProject)
    return window.dreamstudio.project.onStateChange(setProject)
  }, [])

  return (
    <div className={styles.titlebar}>
      <span className={styles.wordmark}>DreamStudio</span>

      <nav className={styles.menu}>
        {(['file', 'edit', 'track', 'view'] as const).map((menu) => (
          <button
            key={menu}
            type="button"
            className={styles.menuItem}
            // Popped up under the button rather than at the cursor, so it lands in
            // the same place whether opened by mouse or keyboard.
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect()
              window.dreamstudio.popupMenu(menu, bounds.left, bounds.bottom)
            }}
          >
            {menu[0].toUpperCase() + menu.slice(1)}
          </button>
        ))}
      </nav>

      <span className={styles.docPath}>
        {project ? `${project.name}${project.dirty ? ' •' : ''}` : ''}
      </span>

      {window.dreamstudio.platform === 'desktop' && (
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
      )}
    </div>
  )
}

function Editor({
  song,
  selectedClipId,
  selectedTrackId,
  tool,
}: {
  song: Song
  selectedClipId: string | null
  selectedTrackId: string | null
  tool: ToolMode
}): React.JSX.Element {
  const [tab, setTab] = useState<'roll' | 'instrument' | 'mixer' | 'tune' | 'keys'>('roll')

  const tabs = [
    { id: 'roll', label: 'Piano roll' },
    { id: 'instrument', label: 'Instrument' },
    { id: 'mixer', label: 'Mixer' },
    { id: 'tune', label: 'Tune' },
    { id: 'keys', label: 'Keys' },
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

      <div className={styles.tabBody}>
        {tab === 'roll' && (
          <PianoRoll song={song} selectedClipId={selectedClipId} tool={tool} />
        )}
        {tab === 'instrument' && <Instrument song={song} selectedTrackId={selectedTrackId} />}
        {tab === 'mixer' && <Mixer song={song} />}
        {tab === 'tune' && (
          <Pending
            title="Tune"
            detail="Pitch detection and correction are implemented and tested; this view needs a recorded take to show."
          />
        )}
        {tab === 'keys' && <Shortcuts />}
      </div>
    </section>
  )
}

/**
 * Bounce the song and hand the samples to the main process to write.
 *
 * Rendering has to happen here — Web Audio does not exist in the main process — but
 * choosing the destination and encoding do not, so they don't.
 */
async function exportAudio(song: Song): Promise<void> {
  const { renderSongToWav } = await import('../audio/render')
  const wav = await renderSongToWav(song)

  const result = await window.dreamstudio.project.exportAudio(wav)
  if (result.error) {
    // eslint-disable-next-line no-alert
    alert(result.error)
  }
}

/** Whether Claude Desktop can reach this app, and a one-click way to make it so. */
function McpStatus(): React.JSX.Element {
  const [status, setStatus] = useState<{ running: boolean; connected: boolean } | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    void window.dreamstudio.mcp.status().then(setStatus)
  }, [])

  async function connect(): Promise<void> {
    const result = await window.dreamstudio.mcp.connect()
    setMessage(result.message)
    setStatus(await window.dreamstudio.mcp.status())
  }

  if (window.dreamstudio.platform === 'web') {
    return <span title="Connecting Claude Desktop over MCP needs the desktop app.">Web demo</span>
  }

  if (!status) return <span />

  const connected = status.running && status.connected

  return (
    <span title={message ?? undefined}>
      <i className={`${styles.led} ${connected ? styles.on : ''}`} />
      {connected ? 'MCP connected' : 'MCP not connected'}
      {!status.connected && status.running && (
        <button type="button" className={styles.linkButton} onClick={() => void connect()}>
          Connect Claude Desktop
        </button>
      )}
    </span>
  )
}

export function AppShell(): React.JSX.Element {
  const snapshot = useSong()
  const song = snapshot?.song ?? null
  const transport = useTransport(song)

  // Selection lives here because two panes share it: the arrangement sets it, the
  // piano roll reads it.
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)

  // The active tool is shell state because the arrangement and the piano roll both
  // obey it — switching to delete should mean "delete" everywhere, not per pane.
  const [tool, setTool] = useState<ToolMode>('select')
  const { bindings } = useShortcuts()

  // The instrument panel follows the selected clip's track, so clicking a clip and
  // then opening Instrument edits the thing you were just looking at.
  const selectedTrackId =
    song?.tracks.find((track) => track.clips.some((clip) => clip.id === selectedClipId))?.id ??
    song?.tracks[0]?.id ??
    null

  // Every shortcut resolves through one table, so the settings panel and the handler
  // can never disagree about what a key does. Ignored while typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return

      const action = shortcutFor(event)
      if (!action) return
      event.preventDefault()

      switch (action) {
        case 'playPause':
          void transport.toggle()
          break
        case 'stop':
          transport.stop()
          break
        case 'goToStart':
          transport.seek(0)
          break
        case 'goToEnd':
          if (song) transport.seek(songLengthTicks(song))
          break
        case 'toggleLoop':
          transport.setLooping(!transport.looping)
          break
        case 'toolSelect':
          setTool('select')
          break
        case 'toolDelete':
          setTool('delete')
          break
        case 'duplicate':
          if (selectedClipId) void edits.duplicateClip(selectedClipId)
          break
        case 'deleteSelection':
          // The piano roll owns Delete while a note is selected in it; it stops the
          // event there, so reaching here means the arrangement's selection is what
          // the user meant.
          if (selectedClipId) void edits.deleteClip(selectedClipId)
          break
        case 'undo':
          void window.dreamstudio.song.runTool('undo', {})
          break
        case 'redo':
          void window.dreamstudio.song.runTool('redo', {})
          break
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [transport, selectedClipId, song])

  // Commands the native menu can't perform itself, because they need Web Audio.
  useEffect(() => {
    return window.dreamstudio.onCommand((command) => {
      if (command === 'play') void transport.toggle()
      if (command === 'stop') transport.stop()
      // The hook runs before the song has loaded, so an early export is ignored
      // rather than bouncing an empty document.
      if (command === 'export-audio' && song) void exportAudio(song)
    })
  }, [transport, song])

  if (!song) return <div className={styles.shell} />

  const clipCount = song.tracks.reduce((total, track) => total + track.clips.length, 0)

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
      <DialogHost />
      <TitleBar />

      <Transport song={song} transport={transport} />

      <div className={styles.body}>
        <Browser />

        <div className={styles.workspace}>
          <Arrangement
            song={song}
            transport={transport}
            onSeek={transport.seek}
            selectedClipId={selectedClipId}
            onSelectClip={setSelectedClipId}
            tool={tool}
            onToolChange={setTool}
            toolKeys={{ select: bindings.toolSelect, delete: bindings.toolDelete }}
          />
          <Editor
            song={song}
            selectedClipId={selectedClipId}
            selectedTrackId={selectedTrackId}
            tool={tool}
          />
        </div>

        <Assistant />
      </div>

      <div className={styles.statusbar}>
        <McpStatus />
        <span>{transport.ready ? '48 kHz · running' : 'Audio idle — press play to start'}</span>
        <span className={styles.statusRight}>
          <span>
            {song.tracks.length} {song.tracks.length === 1 ? 'line' : 'lines'}
          </span>
          <span>
            {clipCount} {clipCount === 1 ? 'track' : 'tracks'}
          </span>
          <span>{noteCount} notes</span>
          <span>{songLengthBars(song)} bars</span>
        </span>
      </div>
    </div>
  )
}
