import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'

import { IPC, type RendererCommand } from '../shared/ipc'

/**
 * Application menus.
 *
 * The window is frameless, so the title bar draws its own menu buttons — but the menus
 * themselves are real native `Menu`s popped up under them. That keeps accelerators,
 * platform conventions and accessibility for free, which a div-based imitation would
 * quietly lose.
 *
 * Every item routes to the same handlers the UI uses, so there is no second code path.
 */

export interface MenuActions {
  newProject(): void | Promise<void>
  open(): void | Promise<void>
  save(): void | Promise<void>
  saveAs(): void | Promise<void>
  exportMidi(): void | Promise<void>
  undo(): void
  redo(): void
  connectClaude(): void | Promise<void>
}

export type MenuName = 'file' | 'edit' | 'track' | 'view'

function send(window: BrowserWindow, command: RendererCommand): void {
  window.webContents.send(IPC.rendererCommand, command)
}

function templates(
  window: BrowserWindow,
  actions: MenuActions,
): Record<MenuName, MenuItemConstructorOptions[]> {
  return {
    file: [
      { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => void actions.newProject() },
      { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => void actions.open() },
      { type: 'separator' },
      { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => void actions.save() },
      { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => void actions.saveAs() },
      { type: 'separator' },
      { label: 'Export Audio…', click: () => send(window, 'export-audio') },
      { label: 'Export MIDI…', click: () => void actions.exportMidi() },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'CmdOrCtrl+Q', role: 'quit' },
    ],
    edit: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => actions.undo() },
      { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: () => actions.redo() },
      { type: 'separator' },
      { label: 'Cut', role: 'cut' },
      { label: 'Copy', role: 'copy' },
      { label: 'Paste', role: 'paste' },
      { label: 'Select All', role: 'selectAll' },
    ],
    track: [
      { label: 'Play / Pause', accelerator: 'Space', click: () => send(window, 'play') },
      { label: 'Stop', click: () => send(window, 'stop') },
      { type: 'separator' },
      {
        label: 'Connect Claude Desktop…',
        click: () => void actions.connectClaude(),
      },
    ],
    view: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', role: 'reload' },
      { label: 'Toggle Developer Tools', accelerator: 'F12', role: 'toggleDevTools' },
      { type: 'separator' },
      { label: 'Actual Size', role: 'resetZoom' },
      { label: 'Zoom In', role: 'zoomIn' },
      { label: 'Zoom Out', role: 'zoomOut' },
      { type: 'separator' },
      { label: 'Toggle Full Screen', role: 'togglefullscreen' },
    ],
  }
}

/**
 * Install the application menu.
 *
 * Kept even though the bar is hidden: it is what binds the accelerators, so
 * Ctrl+S works whether or not anyone opens a menu.
 */
export function installApplicationMenu(window: BrowserWindow, actions: MenuActions): void {
  const built = templates(window, actions)

  const menu = Menu.buildFromTemplate([
    { label: 'File', submenu: built.file },
    { label: 'Edit', submenu: built.edit },
    { label: 'Track', submenu: built.track },
    { label: 'View', submenu: built.view },
  ])

  Menu.setApplicationMenu(menu)
  // The custom title bar replaces it visually; the menu itself stays for shortcuts.
  window.setMenuBarVisibility(false)
}

export function popupMenu(
  window: BrowserWindow,
  actions: MenuActions,
  name: MenuName,
  x: number,
  y: number,
): void {
  const template = templates(window, actions)[name]
  if (!template) return

  Menu.buildFromTemplate(template).popup({
    window,
    x: Math.round(x),
    y: Math.round(y),
  })
}
