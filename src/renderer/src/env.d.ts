import type { NovaApi } from '../../shared/api'

declare global {
  interface Window {
    nova: NovaApi
  }
}

export {}
