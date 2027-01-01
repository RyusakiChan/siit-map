import { describe, expect, it } from 'vitest'
import css from '../index.css?raw'
import { darkPalette, lightPalette } from './colors'

/** The `--name: #hex` values of the first :root block after `from`. */
function cssColors(from: string): Record<string, string> {
  const block = /:root \{([^}]*)\}/.exec(css.slice(css.indexOf(from)))![1]!
  return Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]))
}
const light = cssColors(':root')
const modes = {
  light: { css: light, palette: lightPalette },
  dark: { css: { ...light, ...cssColors('@media (prefers-color-scheme: dark)') }, palette: darkPalette },
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// Every text colour on every fill it is drawn on in index.css.
const text: [string, string][] = [
  ['ink', 'surface'], ['ink', 'subtle'], ['ink', 'action-fill'], ['ink', 'selected-fill'],
  ['muted', 'surface'], ['muted', 'ph'], ['muted', 'sky-top'], ['muted', 'sky-bottom'],
  ['selected-label', 'surface'], ['selected-label', 'selected-fill'],
  ['on-ink', 'ink'],
]

describe.each(Object.entries(modes))('%s mode', (_name, { css: c, palette }) => {
  it.each(text)('--%s on --%s is 4.5:1 or better', (fg, bg) => {
    expect(contrast(c[fg]!, c[bg]!)).toBeGreaterThanOrEqual(4.5)
  })

  it('draws every badge outline at 3:1 or better on the card', () => {
    for (const s of palette.slots) expect(contrast(s.badge, c.surface!)).toBeGreaterThanOrEqual(3)
  })

  it('uses the same colours in the map as on the page', () => {
    const t = palette.tokens
    const shared = { ground: t.ground, surface: t.surface, ink: t.ink, muted: t.muted, line: t.line, 'action-fill': t.actionFill, 'action-edge': t.actionEdge, 'selected-fill': t.selectedFloorFill, 'selected-label': t.selectedFloorLabel, pin: t.youAreHere, 'sky-top': t.skyTop, 'sky-bottom': t.skyBottom }
    for (const [name, value] of Object.entries(shared)) expect(c[name], name).toBe(value.toLowerCase())
  })
})

it('dark mode has its own colour for every department slot and room type', () => {
  expect(darkPalette.slots).toHaveLength(lightPalette.slots.length)
  const tops = [...darkPalette.slots, ...Object.values(darkPalette.typeTints), darkPalette.circulation].map((c) => c.top)
  expect(new Set(tops).size).toBe(tops.length)
})
