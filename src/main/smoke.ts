import { app, type BrowserWindow } from 'electron'

/**
 * Boot smoke test.
 *
 * Launches the real app, waits for the renderer to mount and complete its first IPC
 * round trip, prints what the window actually displays, and exits. That covers the
 * whole path — store, IPC bridge, React — in a terminal, where nobody is looking at
 * a window. Enabled with DREAMSTUDIO_SMOKE=1 so it can never fire in normal use.
 */
export async function runSmokeTest(window: BrowserWindow): Promise<void> {
  const { webContents } = window

  if (webContents.isLoading()) {
    await new Promise<void>((resolve) => webContents.once('did-finish-load', () => resolve()))
  }

  // React needs a frame to mount and the initial song fetch has to come back.
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const text: unknown = await webContents.executeJavaScript('document.body.innerText')
  const rendered = typeof text === 'string' ? text.trim() : ''

  console.log('--- renderer output ---')
  console.log(rendered || '(empty)')
  console.log('--- end renderer output ---')

  // A window still showing the loading state means IPC never delivered.
  const ok = rendered.length > 0 && !rendered.startsWith('Loading song')
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL')
  app.exit(ok ? 0 : 1)
}
