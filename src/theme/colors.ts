import { buildingData } from '../data'
import { slotColors, slotColorsDark, type RoomColor } from './slots'
import type { Department, Room, RoomType } from '../data/types'

/** Pastel Mauve tokens from docs/design/ui-spec.md. The ones the page shares are also in src/index.css. */
const tokens = {
  ground: '#F3F1F3',
  surface: '#FFFFFF',
  ink: '#1D161E',
  muted: '#594C5B',
  line: '#E7E4E7',
  actionFill: '#FCCEE8',
  actionEdge: '#F9A8D4',
  selectedFloorFill: '#FCE7F3',
  selectedFloorLabel: '#A3155F',
  youAreHere: '#F6339A',
  // Map look v2 (docs/design/ui-spec.md): a soft gradient behind the canvas, a lilac-white slab with a darker rim.
  skyTop: '#F7EFF6',
  skyBottom: '#ECE5EF',
  slabTop: '#F3EDF4',
  slabTopViewed: '#FBF8FB',
  slabSide: '#D9CFDB',
  slabSideShade: '#C4B8C7',
  slabRim: '#BFB2C2',
  voidFloor: '#E2D9E4',
  dimmedTop: '#EBE6EC',
  dimmedSide: '#D6CFD7',
  tread: '#CFC7D0',
  liftDoor: '#CFC7D0',
  liftDoorDim: '#DDD6DE',
  logoDim: '#E3DEE4', // multiplied with a dimmed logo picture
}

/** The same tokens for a phone in dark mode: a dark plum map, with light outlines and number tags. */
const darkTokens: typeof tokens = {
  ground: '#171218',
  surface: '#231C25',
  ink: '#F3ECF4',
  muted: '#B9ACBC',
  line: '#3F3542',
  actionFill: '#6B2450',
  actionEdge: '#B0508A',
  selectedFloorFill: '#4B1B38',
  selectedFloorLabel: '#FFB0D8',
  youAreHere: '#F6339A',
  skyTop: '#1B151D',
  skyBottom: '#131015',
  slabTop: '#29212C',
  slabTopViewed: '#312834',
  slabSide: '#221A25',
  slabSideShade: '#1B141D',
  slabRim: '#6A5C6E',
  voidFloor: '#1F1822',
  dimmedTop: '#3B313E',
  dimmedSide: '#2D2430',
  tread: '#8A7F8D',
  liftDoor: '#9A8F9D',
  liftDoorDim: '#4A3F4D',
  logoDim: '#6F6672',
}

/** Ink of printed things (the QR poster, the pin's dot in its white ring): dark in both modes. */
export const PRINT_INK = tokens.ink

export { slotColors, slotColor, type RoomColor } from './slots'

/** Tints for rooms without a department, by type. `side` is the lit wall; `shade` the wall facing away from the light. */
export interface TypeTint extends RoomColor {
  shade: string
}
export const typeTints = {
  study: { top: '#E6D7FD', side: '#CCBAEC', shade: '#B8A4DB', badge: tokens.muted }, // classrooms, laboratories
  office: { top: '#F9DEEC', side: '#E2C1D4', shade: '#CEABC0', badge: tokens.muted }, // offices, conference rooms
  library: { top: '#D7EED7', side: '#B7D7B7', shade: '#9FC49F', badge: tokens.muted },
  facility: { top: '#D4EFF4', side: '#B2D9E0', shade: '#9AC5CD', badge: tokens.muted }, // restrooms and other facilities
  other: { top: '#F0E7F2', side: '#D9CBDD', shade: '#C6B6CA', badge: tokens.muted },
} satisfies Record<string, TypeTint>

export type TintKey = keyof typeof typeTints

export function tintKeyOf(type: RoomType): TintKey | 'circulation' {
  switch (type) {
    case 'classroom':
    case 'laboratory':
      return 'study'
    case 'office':
    case 'conferenceroom':
      return 'office'
    case 'library':
      return 'library'
    case 'restroom':
    case 'foodservice':
    case 'lobby':
      return 'facility'
    case 'stairs':
    case 'elevator':
      return 'circulation'
    default:
      return 'other'
  }
}

const circulation: RoomColor = { top: '#A89EA9', side: '#8F8490', badge: tokens.muted }

/** Every colour the app picks in code, for one mode. Components read the current one with usePalette(). */
export interface Palette {
  name: 'light' | 'dark'
  tokens: typeof tokens
  /** The 8 department slots, in the order of slotColors. */
  slots: RoomColor[]
  typeTints: Record<TintKey, RoomColor>
  /** Lifts and stairs. */
  circulation: RoomColor
}

export const lightPalette: Palette = { name: 'light', tokens, slots: slotColors, typeTints, circulation }

export const darkPalette: Palette = {
  name: 'dark',
  tokens: darkTokens,
  slots: slotColorsDark,
  // The light tints at about half the lightness, with more colour so they stay apart on the dark slab.
  typeTints: {
    study: { top: '#675185', side: '#47365E', badge: darkTokens.muted },
    office: { top: '#785468', side: '#543948', badge: darkTokens.muted },
    library: { top: '#4A6A4B', side: '#314A31', badge: darkTokens.muted },
    facility: { top: '#416971', side: '#2A494E', badge: darkTokens.muted },
    other: { top: '#6A5E6D', side: '#49404B', badge: darkTokens.muted },
  },
  circulation: { top: '#7D727F', side: '#574D5A', badge: darkTokens.muted },
}

export const deptColor = (dept: Pick<Department, 'colorSlot'> | undefined, palette = lightPalette): RoomColor | undefined =>
  dept && palette.slots[dept.colorSlot]

const deptBySlot = new Map(buildingData.departments.map((d) => [d.id, d]))

export function roomColor(room: Room, palette = lightPalette): RoomColor {
  if (room.type === 'stairs' || room.type === 'elevator') return palette.circulation
  // A shared room (departmentIds) gets the no-department tint of its type.
  if (room.departmentId) {
    const c = deptColor(deptBySlot.get(room.departmentId), palette)
    if (c) return c
  }
  const key = tintKeyOf(room.type)
  return key === 'circulation' ? palette.circulation : palette.typeTints[key]
}

/** Outline color of a department letter badge (falls back to the muted ink). */
export function departmentBadgeColor(departmentId: string | null, palette = lightPalette): string {
  return (departmentId && deptColor(deptBySlot.get(departmentId), palette)?.badge) || palette.tokens.muted
}
