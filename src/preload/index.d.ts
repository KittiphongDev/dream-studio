import type { DreamStudioApi } from '../shared/ipc'

declare global {
  interface Window {
    dreamstudio: DreamStudioApi
  }
}

export {}
