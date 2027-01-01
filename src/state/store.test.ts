import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it.each([
  ['th', null, 'th'],
  ['th-TH', null, 'th'],
  ['fr-FR', null, 'en'],
  ['th-TH', 'en', 'en'],
  ['en-US', 'th', 'th'],
  ['th-TH', 'invalid', 'th'],
])('initializes language for browser %s and saved choice %s', async (language, saved, expected) => {
  vi.stubGlobal('navigator', { language })
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => key === 'siit-map.lang' ? saved : null },
  })
  const { useAppStore } = await import('./store')
  expect(useAppStore.getState().lang).toBe(expected)
})
