import { createRoot } from 'react-dom/client'

import { createWebApi } from './api'
import { WebMenus } from './WebMenus'

/**
 * Entry point of the browser build.
 *
 * Installs the in-page API where the preload bridge would have put it, then starts the
 * same renderer the desktop app runs.
 */

const host = createWebApi()
window.dreamstudio = host.api

// The shortcuts the desktop app gets from its native menu's accelerators.
window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 's') {
    event.preventDefault()
    void host.api.project.save()
  } else if (key === 'o') {
    event.preventDefault()
    void host.api.project.open().then((result) => {
      // eslint-disable-next-line no-alert
      if (result.error) alert(result.error)
    })
  }
})

const menuRoot = document.createElement('div')
document.body.append(menuRoot)
createRoot(menuRoot).render(<WebMenus host={host} />)

await import('@renderer/main')
