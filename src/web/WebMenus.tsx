import { useEffect, useState } from 'react'

import { ContextMenu, type MenuItem } from '@renderer/ui/ContextMenu'

import type { MenuRequest, WebHost } from './api'

/**
 * The title-bar menus for the browser build.
 *
 * The desktop app pops up native menus from the main process. A page has no native
 * menus, so the same items are drawn with the app's own context menu, and each one
 * calls the same API the native menu calls.
 */
export function WebMenus({ host }: { host: WebHost }): React.JSX.Element | null {
  const [open, setOpen] = useState<MenuRequest | null>(null)

  useEffect(() => host.onMenu(setOpen), [host])

  if (!open) return null

  const { api } = host
  const report = async (result: Promise<{ ok: boolean; error?: string } | void>): Promise<void> => {
    const outcome = await result
    // eslint-disable-next-line no-alert
    if (outcome && outcome.error) alert(outcome.error)
  }

  const items: Record<MenuRequest['menu'], MenuItem[]> = {
    file: [
      { label: 'New project', onSelect: () => void report(api.project.newProject()) },
      { label: 'Open…', onSelect: () => void report(api.project.open()) },
      { separator: true, label: '' },
      { label: 'Save (download)', onSelect: () => void report(api.project.save()) },
      { separator: true, label: '' },
      { label: 'Export audio (WAV)', onSelect: () => host.runCommand('export-audio') },
      { label: 'Export MIDI', onSelect: () => void report(api.project.exportMidi()) },
    ],
    edit: [
      { label: 'Undo', onSelect: () => void api.song.undo() },
      { label: 'Redo', onSelect: () => void api.song.redo() },
    ],
    track: [
      { label: 'Play / pause', onSelect: () => host.runCommand('play') },
      { label: 'Stop', onSelect: () => host.runCommand('stop') },
    ],
    view: [
      {
        label: document.fullscreenElement ? 'Exit full screen' : 'Full screen',
        onSelect: () => {
          if (document.fullscreenElement) void document.exitFullscreen()
          else void document.documentElement.requestFullscreen()
        },
      },
    ],
  }

  return (
    <ContextMenu x={open.x} y={open.y} items={items[open.menu]} onClose={() => setOpen(null)} />
  )
}
