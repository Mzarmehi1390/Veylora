import type { VeyloraApi } from '../../shared/api'

declare global {
  interface Window {
    veylora: VeyloraApi
  }
}

export {}
