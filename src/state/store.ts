import { create } from 'zustand'
import { buildingData as data } from '../data'
import { polygonCentroid } from '../data/geometry'
import { planRoute, type RouteEnd, type RoutePlan } from '../nav'
import { go, routeHashPath } from '../router'
import type { Lang, StringKey } from '../i18n/strings'
import { readStore, writeStore } from '../storage'

/** 'all' shows the stacked building; a number shows that floor alone. */
export type FloorView = 'all' | number
export type Snap = 'peek' | 'full'

/** A request to glide the camera somewhere; `tick` makes repeats count. */
export interface Focus {
  tick: number
  x: number
  z: number
  floor: number
  /** Camera azimuth in radians (0 looks north); omitted keeps the current one. */
  azimuth?: number
  /** The "You are here" view: close behind the pin, looking the way the scanner faces. */
  here?: boolean
}

export interface HerePin {
  id: string
  floor: number
  x: number
  z: number
  facingDeg: number
  /** A stairs-landing board: the person stands half a floor above `floor`. */
  landing?: boolean
}

export type NoticeKey = 'roomGone' | 'deptGone' | 'linkCopied' | 'routeNone' | 'qrGone'

/** Room types a category chip or tile filters the search to. */
export interface TypeFilter {
  labelKey: StringKey
  types: string[]
}

/** A route on show: where it starts, where it goes, its directions and the step the person is on. */
export interface ActiveRoute {
  from: RouteEnd
  toId: string
  plan: RoutePlan
  step: number
}

/** A QR scan counts as "where you are" for this long. */
const SCAN_TTL_MS = 30 * 60 * 1000
const SCAN_KEY = 'siit-map.lastScan'
const STAIRS_KEY = 'siit-map.avoidStairs'
const qrIds = new Set(data.qrPoints.map((q) => q.id))

function loadScan(): { id: string; at: number } | null {
  try {
    const v: unknown = JSON.parse(readStore(SCAN_KEY) ?? 'null')
    const o = v as { id?: unknown; at?: unknown } | null
    return o && typeof o.id === 'string' && typeof o.at === 'number' ? { id: o.id, at: o.at } : null
  } catch {
    return null
  }
}

/** Route link segment for a start: `@<qr id>` for a QR spot, the room id otherwise. */
export const fromToken = (from: RouteEnd): string => (from.kind === 'qr' ? `@${from.id}` : from.id)

/** Reads a route link's start: `@<qr id>` is a QR spot; anything else is a room id. */
export function parseFrom(token: string): RouteEnd | null {
  if (token.startsWith('@')) return qrIds.has(token.slice(1)) ? { kind: 'qr', id: token.slice(1) } : null
  return data.rooms.some((r) => r.id === token) ? { kind: 'room', id: token } : null
}

interface AppState {
  view: FloorView
  selectedRoomId: string | null
  snap: Snap
  /** Height (px) of the peek card, so the map can be framed above it. */
  peekH: number
  /** True when the camera is close enough to show small-room labels. */
  zoomedIn: boolean
  lang: Lang
  searchOpen: boolean
  filter: TypeFilter | null
  keyOpen: boolean
  /** Floor you came from after a cross-floor result, shown as a dot on the picker. */
  previousFloor: number | null
  banner: { floor: number; from: number } | null
  here: HerePin | null
  /** Live compass: off, waiting for permission or the first reading, on, or not available on this phone. */
  compass: 'off' | 'starting' | 'on' | 'unavailable'
  /** Degrees clockwise from true north, or null when there is no reliable reading. Stays on the phone. */
  compassHeading: number | null
  /** The "You are here" banner and Near you sheet are open (closing them keeps a small pin). */
  hereOpen: boolean
  /** The camera or floor moved away from the QR view, so "Back to where I am" shows. */
  hereMoved: boolean
  /** Set while search is picking a start-from-here destination: the QR id the route starts from. */
  searchFromQr: string | null
  highlightDeptId: string | null
  focus: Focus | null
  notice: { key: NoticeKey; tick: number } | null
  /** The QR point last scanned and when (remembered on this phone for 30 minutes). */
  lastScan: { id: string; at: number } | null
  route: ActiveRoute | null
  /** During a route, a tap on another room only flashes its number tag (no card, the route stays). */
  routeTap: { id: string; tick: number } | null
  /** "Avoid stairs": routes use lifts only. Remembered on this phone. */
  avoidStairs: boolean
  /** Set while the From picker is open: the destination the person is choosing a start for. */
  fromPicker: { toId: string } | null

  setView: (view: FloorView) => void
  /** Selecting a room also switches to its floor. */
  selectRoom: (id: string | null, opts?: { focus?: boolean; cross?: boolean; snap?: Snap }) => void
  setSnap: (snap: Snap) => void
  setPeekH: (px: number) => void
  setZoomedIn: (zoomedIn: boolean) => void
  setLang: (lang: Lang) => void
  openSearch: (filter?: TypeFilter | null) => void
  closeSearch: () => void
  setKeyOpen: (open: boolean) => void
  dismissBanner: () => void
  showHere: (qrId: string) => boolean
  closeHere: () => void
  setCompass: (compass: AppState['compass'], heading: number | null) => void
  /** Brings the QR view back after the person moved the map. */
  recenterHere: () => void
  markMoved: () => void
  openSearchFromHere: () => void
  highlightDept: (id: string | null) => void
  showNotice: (key: NoticeKey) => void
  clearNotice: () => void
  /**
   * Asks for a route by changing the hash (so Back and Share work); RouteEffects then calls `applyRoute`.
   * fromId null means "where I am": the QR spot scanned in the last 30 minutes, else the From picker opens.
   */
  requestRoute: (fromId: string | null, toId: string) => void
  /** Plans and shows a route (called when the hash says so). Returns false when there is none. */
  applyRoute: (from: RouteEnd, toId: string) => boolean
  setRouteStep: (step: number) => void
  /** Leaves route mode and shows the destination's room card. */
  endRoute: () => void
  /** Drops the route state without touching the hash (Back already moved it). */
  clearRoute: () => void
  setAvoidStairs: (avoid: boolean) => void
  openFromPicker: (toId: string) => void
  closeFromPicker: () => void
}

let tick = 0

/** The camera request for a QR spot: azimuth is minus the facing, because the camera looks away from where it sits. */
function hereFocus(qr: { position: [number, number]; floor: number; facingDeg: number }): Focus {
  return { tick: ++tick, x: qr.position[0], z: qr.position[1], floor: qr.floor, azimuth: (-qr.facingDeg * Math.PI) / 180, here: true }
}

/**
 * The camera for a route step. A poster-facing step shows the QR view; so does a landing step that goes down (the landing's own floor).
 * A landing step that goes up starts on the floor above, where the pin is not shown, so it looks at the stairs there.
 */
function stepFocus(step: { type: string; floor: number; point: [number, number]; direction?: string }, qr: { position: [number, number]; floor: number; facingDeg: number } | undefined): Focus {
  if (qr && (step.type === 'orient' || (step.type === 'landing' && step.direction === 'down'))) return hereFocus(qr)
  return { tick: ++tick, x: step.point[0], z: step.point[1], floor: step.floor }
}

/** The pin for a QR spot, or null when the id is not on the map. */
function pinOf(id: string): HerePin | null {
  const qr = data.qrPoints.find((q) => q.id === id)
  return qr ? { id: qr.id, floor: qr.floor, x: qr.position[0], z: qr.position[1], facingDeg: qr.facingDeg, ...(qr.landing ? { landing: true } : {}) } : null
}

function loadLang(): Lang {
  const saved = readStore('siit-map.lang')
  if (saved === 'en' || saved === 'th') return saved
  return /^th(?:-|$)/i.test(globalThis.navigator?.language ?? '') ? 'th' : 'en'
}

export const useAppStore = create<AppState>((set, get) => ({
  view: 'all',
  selectedRoomId: null,
  snap: 'peek',
  peekH: 130,
  zoomedIn: false,
  lang: loadLang(),
  searchOpen: false,
  filter: null,
  keyOpen: false,
  previousFloor: null,
  banner: null,
  here: null,
  compass: 'off',
  compassHeading: null,
  hereOpen: false,
  hereMoved: false,
  searchFromQr: null,
  highlightDeptId: null,
  focus: null,
  notice: null,
  lastScan: loadScan(),
  route: null,
  routeTap: null,
  avoidStairs: readStore(STAIRS_KEY) === '1',
  fromPicker: null,

  setView: (view) => {
    const { selectedRoomId, route } = get()
    if (route && typeof view === 'number') {
      // Tapping a floor during a route shows that floor's leg and jumps to its first step.
      const at = route.plan.steps.findIndex((st) => st.floor === view)
      if (at >= 0) {
        if (route.plan.steps[route.step]!.floor !== view) get().setRouteStep(at)
        return
      }
    }
    const sel = data.rooms.find((r) => r.id === selectedRoomId)
    // Leaving a floor clears a selection that would no longer be on show.
    const keep = !sel || view === 'all' || sel.floor === view || route !== null
    set({ view, banner: null, previousFloor: null, hereMoved: true, ...(keep ? {} : { selectedRoomId: null }) })
  },

  selectRoom: (id, opts = {}) => {
    const room = id ? data.rooms.find((r) => r.id === id) : undefined
    const active = get().route
    if (active) {
      // In route mode no tap ends the route: another room only shows its number tag for a moment.
      if (room && room.id !== active.toId) {
        const mark = { id: room.id, tick: ++tick }
        set({ routeTap: mark })
        setTimeout(() => {
          if (get().routeTap?.tick === mark.tick) set({ routeTap: null })
        }, 1600)
      }
      return
    }
    if (!room) {
      set({ selectedRoomId: null, snap: 'peek' })
      return
    }
    const { view, here } = get()
    const from = typeof view === 'number' ? view : (here?.floor ?? null)
    const cross = opts.cross && from !== null && from !== room.floor
    const [x, z] = polygonCentroid(room.polygon)
    set({
      selectedRoomId: room.id,
      view: room.floor,
      hereMoved: true,
      snap: opts.snap ?? 'peek',
      banner: cross ? { floor: room.floor, from } : null,
      previousFloor: cross ? from : null,
      ...(opts.focus ? { focus: { tick: ++tick, x, z, floor: room.floor } } : {}),
    })
  },

  setSnap: (snap) => set({ snap }),
  setPeekH: (peekH) => set({ peekH }),
  setZoomedIn: (zoomedIn) => set({ zoomedIn }),
  setLang: (lang) => {
    writeStore('siit-map.lang', lang)
    set({ lang })
  },
  openSearch: (filter = null) => set({ searchOpen: true, filter, searchFromQr: null }),
  closeSearch: () => set({ searchOpen: false, filter: null, searchFromQr: null }),
  setKeyOpen: (keyOpen) => set({ keyOpen }),
  dismissBanner: () => set({ banner: null }),

  /** Returns false for an unknown QR id (the caller then shows the normal map). */
  showHere: (qrId) => {
    const qr = data.qrPoints.find((q) => q.id === qrId)
    if (!qr) return false
    const scan = { id: qr.id, at: Date.now() }
    writeStore(SCAN_KEY, JSON.stringify(scan))
    set({
      lastScan: scan,
      route: null,
      here: pinOf(qr.id),
      hereOpen: true,
      hereMoved: false,
      searchOpen: false,
      searchFromQr: null,
      view: qr.floor,
      selectedRoomId: null,
      banner: null,
      previousFloor: null,
      highlightDeptId: null,
      focus: hereFocus(qr),
    })
    return true
  },

  closeHere: () => set({ hereOpen: false }),
  setCompass: (compass, compassHeading) => set((s) => (s.compass === compass && s.compassHeading === compassHeading ? s : { compass, compassHeading })),

  recenterHere: () => {
    const qr = data.qrPoints.find((q) => q.id === get().here?.id)
    if (!qr) return
    set({ hereMoved: false, view: qr.floor, selectedRoomId: null, banner: null, previousFloor: null, highlightDeptId: null, focus: hereFocus(qr) })
  },

  markMoved: () => {
    if (get().here && !get().hereMoved) set({ hereMoved: true })
  },

  openSearchFromHere: () => {
    const id = get().here?.id
    if (id) set({ searchOpen: true, filter: null, searchFromQr: id })
  },

  highlightDept: (highlightDeptId) => set({ highlightDeptId, ...(highlightDeptId ? { selectedRoomId: null, view: 'all' as const } : {}) }),
  showNotice: (key) => set({ notice: { key, tick: ++tick } }),
  clearNotice: () => set({ notice: null }),
  requestRoute: (fromId, toId) => {
    if (!data.rooms.some((r) => r.id === toId)) {
      get().showNotice('roomGone')
      return
    }
    const scan = fromId === null ? recentScanId() : null
    if (fromId === null && !scan) {
      // No start known: show the destination and ask where from.
      get().selectRoom(toId, { focus: true, cross: true })
      get().openFromPicker(toId)
      return
    }
    // The assistant names a room id; a room id wins over a QR id with the same text.
    const token = scan ? `@${scan}` : (fromId as string)
    if (!parseFrom(token)) {
      get().showNotice('routeNone')
      return
    }
    go(routeHashPath(token, toId))
  },

  applyRoute: (from, toId) => {
    const plan = planRoute(from, toId, { avoidStairs: get().avoidStairs })
    if (!plan || plan.steps.length === 0) {
      get().showNotice('routeNone')
      return false
    }
    const step = plan.steps[0]!
    const qr = from.kind === 'qr' ? data.qrPoints.find((q) => q.id === from.id) : undefined
    set({
      route: { from, toId, plan, step: 0 },
      fromPicker: null,
      searchOpen: false,
      filter: null,
      selectedRoomId: toId,
      snap: 'peek',
      hereOpen: false,
      // A route from another place replaces the QR pin; one from the QR shows it (also on a reload or a shared link).
      here: from.kind === 'qr' ? pinOf(from.id) : null,
      searchFromQr: null,
      banner: null,
      previousFloor: null,
      highlightDeptId: null,
      view: step.floor,
      focus: stepFocus(step, qr),
    })
    return true
  },

  setRouteStep: (index) => {
    const { route } = get()
    if (!route) return
    const i = Math.max(0, Math.min(route.plan.steps.length - 1, index))
    const step = route.plan.steps[i]!
    const qr = step.type === 'orient' || step.type === 'landing' ? data.qrPoints.find((q) => q.id === step.qrId) : undefined
    set({
      route: { ...route, step: i },
      view: step.floor,
      focus: stepFocus(step, qr),
    })
  },

  endRoute: () => {
    const { route } = get()
    if (!route) return
    set({ route: null })
    go(`/room/${encodeURIComponent(route.toId)}`, true)
  },

  clearRoute: () => {
    if (get().route) set({ route: null })
  },

  setAvoidStairs: (avoidStairs) => {
    writeStore(STAIRS_KEY, avoidStairs ? '1' : '0')
    set({ avoidStairs })
    const { route } = get()
    if (route) get().applyRoute(route.from, route.toId)
  },

  openFromPicker: (toId) => set({ fromPicker: { toId }, searchOpen: false }),
  closeFromPicker: () => set({ fromPicker: null }),
}))

/** The QR point scanned in the last 30 minutes (this visit or an earlier one), if any. */
export function recentScanId(now = Date.now()): string | null {
  const scan = useAppStore.getState().lastScan
  return scan && qrIds.has(scan.id) && now - scan.at < SCAN_TTL_MS ? scan.id : null
}
