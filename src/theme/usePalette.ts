import { useSyncExternalStore } from 'react'
import { darkPalette, lightPalette, type Palette } from './colors'

const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null

function subscribe(onChange: () => void) {
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

/** The colours for the phone's light or dark setting; the component redraws when the setting changes. */
export const usePalette = (): Palette => useSyncExternalStore(subscribe, () => (query?.matches ? darkPalette : lightPalette))
