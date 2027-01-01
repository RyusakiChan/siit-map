import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { CameraControls, CameraControlsImpl, Html, Line } from '@react-three/drei'
import * as THREE from 'three'
import { buildingData as data } from '../data'
import { roomById, deptsOf } from '../data/lookup'
import { roomDeptIds } from '../data/departments'
import { polygonArea, polygonCentroid } from '../data/geometry'
import type { Point, Room } from '../data/types'
import { posterSpot } from '../nav/orient'
import { departmentBadgeColor, PRINT_INK, roomColor } from '../theme/colors'
import { usePalette } from '../theme/usePalette'
import { liftDoorGeometry, shadeExtrusion, stairsGeometry, STAIR_HEIGHT_RATIO } from './connectors'
import { useT } from '../i18n'
import { useAppStore, type FloorView } from '../state/store'
import { buildKiosk, KIOSK_HEIGHT, setKioskDim, type KioskModel } from './kiosks'
import { FacilityIcon } from './icons'
import { hasIcon } from './iconTypes'
import { clamp01, ease, easeOutExpo, floorState, reducedMotion, roomState, setFrameRequester, startTransition, stepTransition, transition } from './motion'

const SLAB_THICKNESS = 0.3
const ROOM_HEIGHT = 3
const RISE = 0.3 // a selected room grows 30% taller
const BIG_ROOM_AREA = 200 // m²: bigger rooms are always labelled in single-floor view
const FOV = 40
// The map is fitted into the screen area the chrome leaves free (px).
const INSET_TOP = 158 // below the top bar, chips, status row and banner
const INSET_BOTTOM = 104 // above the bottom bar
const INSET_LEFT = 16
const INSET_RIGHT = 62 // left of the floor picker, with a gap
const FULL_SHEET = 0.53 // the full room card covers the bottom 53% of the screen

const outline = data.building.outline
const bounds = outline.reduce(
  (b, [x, z]) => ({ minX: Math.min(b.minX, x), maxX: Math.max(b.maxX, x), minZ: Math.min(b.minZ, z), maxZ: Math.max(b.maxZ, z) }),
  { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity },
)
const center = { x: (bounds.minX + bounds.maxX) / 2, z: (bounds.minZ + bounds.maxZ) / 2 }
// Floors are drawn further apart than their real height so the stack reads clearly.
const STACK_SPREAD = 1.75
const elevationOf = (level: number) => (data.floors.find((f) => f.level === level)?.elevation ?? 0) * STACK_SPREAD
/** A stairs-landing board is half a floor above its floor: half the scene spacing to the next floor. */
const landingLift = (here: { floor: number; landing?: boolean } | null) => (here?.landing ? (elevationOf(here.floor + 1) - elevationOf(here.floor)) / 2 : 0)
const topElevation = Math.max(...data.floors.map((f) => elevationOf(f.level)))

// The shape lives in the XY plane. After rotating -90deg about X, shape y maps
// to world -z and the extrusion depth maps to world +y (up).
function toShape(points: Point[], holes: Point[][] = []): THREE.Shape {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)))
  // Holes (open atriums) are cut out of the slab; their walls use the same side material as the slab edge.
  shape.holes = holes.map((h) => new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))))
  return shape
}

function extrude(points: Point[], depth: number, holes: Point[][] = []): THREE.ExtrudeGeometry {
  const g = new THREE.ExtrudeGeometry(toShape(points, holes), { depth, bevelEnabled: false })
  shadeExtrusion(g)
  return g
}

const doorPos = new Map(data.walkways.nodes.map((n) => [n.id, n.position] as const))
const voidsOf = (level: number): Point[][] => data.floors.find((f) => f.level === level)?.voids ?? []

// ExtrudeGeometry material groups: 0 = top and bottom caps, 1 = side walls. The key light from the north-west
// is baked into the wall vertex colours (connectors.ts), so no lights or shadows are needed.
function makeMaterials(double = false): [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial] {
  const side = double ? THREE.DoubleSide : THREE.FrontSide
  return [
    new THREE.MeshBasicMaterial({ toneMapped: false, vertexColors: true, side }),
    new THREE.MeshBasicMaterial({ toneMapped: false, vertexColors: true, side }),
  ]
}

// Dark lines in both modes: they read as a groove on a light room and on a dark one.
const NOSING_MATERIAL = new THREE.LineBasicMaterial({ color: PRINT_INK, transparent: true, opacity: 0.2, depthWrite: false })
const EDGE_MATERIAL = new THREE.LineBasicMaterial({ color: PRINT_INK, transparent: true, opacity: 0.14, depthWrite: false })

const ringPoints = (poly: Point[], y: number) => [...poly, poly[0]!].map(([x, z]) => new THREE.Vector3(x, y, z))

// Invisible but still hit by taps: writes neither colour nor depth.
const HIT_MATERIAL = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
const HIT_HEIGHT = 2

function setAlpha(mats: THREE.Material[], alpha: number) {
  for (const m of mats) {
    m.opacity = alpha
    m.transparent = alpha < 0.999
    m.depthWrite = alpha >= 0.999
  }
}

interface RoomItem {
  room: Room
  geometry: THREE.BufferGeometry
  /** Extruded blocks are modelled in the XY plane and rotated flat; stair cores are built upright. */
  rotated: boolean
  top: THREE.MeshBasicMaterial
  side: THREE.MeshBasicMaterial
  colors: { top: THREE.Color; side: THREE.Color }
  /** Thin line round the room top that keeps neighbours of the same type apart. */
  edge: THREE.BufferGeometry | null
  /** Height of the block (stair cores stand lower than other rooms). */
  height: number
  /** Dark line along the front edge of every stair tread. */
  nosing: THREE.BufferGeometry | null
  /** Lift door leaves. */
  door: { geometry: THREE.BufferGeometry; material: THREE.MeshBasicMaterial } | null
  /** Hand-built model (ATM, drink kiosk) that stands in the room instead of the block. */
  /** Logo picture lying on the room (roof decal) or standing on a machine's header. */
  logo: LogoSpec | null
  kiosk: { model: KioskModel; logoMaterial: THREE.MeshBasicMaterial; hit: THREE.BufferGeometry; hitAt: [number, number] } | null
}

interface RoomLive {
  group: THREE.Group | null
  from: { raise: number; dim: number }
  to: { raise: number; dim: number }
  cur: { raise: number; dim: number }
  /** Dim level last written into a machine's vertex colours. */
  drawnDim: number
}

interface FloorVals {
  offset: number
  slab: number // slab opacity
  g: number // 0 = rooms flat inside the slab, 1 = full height
  viewed: number // 1 when this is the single floor on show
}

const lerp = THREE.MathUtils.lerp

const LOGO_PLANE = new THREE.PlaneGeometry(1, 1)
const WHITE = new THREE.Color('#ffffff')
const ROOF_LOGO_WIDTH = 5.5 // m, a roof decal is bigger than a real sign so it reads at map scale

interface LogoSpec {
  src: string
  position: [number, number, number]
  rotation: [number, number, number]
  /** The picture is fitted inside this box (metres), keeping its aspect ratio. */
  box: [number, number]
}

/** A machine's logo stands just in front of its header; any other room gets a flat decal on its roof. */
function logoSpec(room: Room, kiosk: KioskModel | null): LogoSpec {
  const src = room.logo!
  if (kiosk) {
    const { center, normal, width, height } = kiosk.logo
    return {
      src,
      position: [center[0] + normal[0] * 0.006, center[1], center[2] + normal[1] * 0.006],
      rotation: [0, Math.atan2(normal[0], normal[1]), 0],
      box: [width, height],
    }
  }
  const [cx, cz] = polygonCentroid(room.polygon)
  return { src, position: [cx, ROOM_HEIGHT + 0.03, cz], rotation: [-Math.PI / 2, 0, 0], box: [ROOF_LOGO_WIDTH, ROOF_LOGO_WIDTH] }
}

function dimLogo(m: THREE.MeshBasicMaterial, tint: THREE.Color, dim: number) {
  m.color.lerpColors(WHITE, tint, dim)
  m.opacity = 1 - 0.45 * dim
}

/** Unlit textured plane. The texture loads when the layer mounts and is disposed with it. */
function LogoDecal({ roomId, spec, live }: { roomId: string; spec: LogoSpec; live: { current: Map<string, RoomLive> } }) {
  const { tokens } = usePalette()
  const dimTint = useMemo(() => new THREE.Color(tokens.logoDim), [tokens])
  const invalidate = useThree((s) => s.invalidate)
  const [tex, setTex] = useState<THREE.Texture | null>(null)
  useEffect(() => {
    let cancelled = false
    let loaded: THREE.Texture | null = null
    new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}${spec.src}`, (t) => {
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = 4
      if (cancelled) {
        t.dispose()
        return
      }
      loaded = t
      setTex(t)
      invalidate()
    })
    return () => {
      cancelled = true
      loaded?.dispose()
    }
  }, [spec.src, invalidate])
  const material = useMemo(
    () => (tex ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }) : null),
    [tex],
  )
  useEffect(() => () => material?.dispose(), [material])
  const size = useMemo(() => {
    const img = tex?.image as { width: number; height: number } | undefined
    if (!img) return [0, 0] as const
    const k = Math.min(spec.box[0] / img.width, spec.box[1] / img.height)
    return [img.width * k, img.height * k] as const
  }, [tex, spec.box])
  useFrame(() => {
    if (!material) return
    const dim = live.current.get(roomId)?.cur.dim ?? 0
    dimLogo(material, dimTint, dim)
  })
  if (!material) return null
  return <mesh geometry={LOGO_PLANE} material={material} position={spec.position} rotation={spec.rotation} scale={[size[0], size[1], 1]} renderOrder={3} />
}

/** The parts of a machine the scene owns: logo-face material and a tap box over the whole polygon. */
function kioskParts(model: KioskModel, polygon: Point[]): NonNullable<RoomItem['kiosk']> {
  const xs = polygon.map((p) => p[0])
  const zs = polygon.map((p) => p[1])
  return {
    model,
    logoMaterial: new THREE.MeshBasicMaterial({ color: model.logo.color, toneMapped: false }),
    hit: new THREE.BoxGeometry(Math.max(...xs) - Math.min(...xs), HIT_HEIGHT, Math.max(...zs) - Math.min(...zs)),
    hitAt: [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...zs) + Math.min(...zs)) / 2],
  }
}

function FloorLayer({ level }: { level: number }) {
  const palette = usePalette()
  const { tokens } = palette
  const elevation = elevationOf(level)
  const root = useRef<THREE.Group>(null)
  const allSlab = level === 1 ? 0.95 : 0.55
  const anim = useRef({
    epoch: -1,
    from: { offset: 0, slab: allSlab, g: 1, viewed: 0 } as FloorVals,
    to: { offset: 0, slab: allSlab, g: 1, viewed: 0 } as FloorVals,
    cur: { offset: 0, slab: allSlab, g: 1, viewed: 0 } as FloorVals,
  })
  const slabGeometry = useMemo(() => extrude(outline, SLAB_THICKNESS, voidsOf(level)), [level])
  const slab = useMemo(() => makeMaterials(), [])
  const items = useMemo<RoomItem[]>(
    () =>
      data.rooms
        .filter((r) => r.floor === level)
        .map((room): RoomItem => {
          const c = roomColor(room, palette)
          const doorAt = room.door ? doorPos.get(room.door) : undefined
          const stairs = room.type === 'stairs' ? stairsGeometry(room.polygon, doorAt, ROOM_HEIGHT * STAIR_HEIGHT_RATIO) : null
          const [top, side] = makeMaterials(!!stairs)
          const kiosk = room.model ? buildKiosk(room.model, room.polygon, doorAt, palette.tokens) : null
          const liftDoor = room.type === 'elevator' ? liftDoorGeometry(room.polygon, doorAt) : null
          return {
            room,
            geometry: kiosk?.geometry ?? stairs?.geometry ?? extrude(room.polygon, ROOM_HEIGHT),
            height: kiosk ? kiosk.height : stairs ? ROOM_HEIGHT * STAIR_HEIGHT_RATIO : ROOM_HEIGHT,
            kiosk: kiosk ? kioskParts(kiosk, room.polygon) : null,
            logo: room.logo ? logoSpec(room, kiosk) : null,
            nosing: stairs?.nosing ?? null,
            rotated: !stairs && !kiosk,
            top,
            side,
            colors: { top: new THREE.Color(stairs ? palette.tokens.tread : c.top), side: new THREE.Color(c.side) },
            edge: stairs || kiosk ? null : new THREE.BufferGeometry().setFromPoints(ringPoints(room.polygon, ROOM_HEIGHT + 0.02)),
            door: liftDoor ? { geometry: liftDoor, material: new THREE.MeshBasicMaterial({ color: palette.tokens.liftDoor, toneMapped: false, side: THREE.DoubleSide }) } : null,
          }
        }),
    [level, palette],
  )
  const live = useRef(new Map<string, RoomLive>())
  const scratch = useMemo(() => new THREE.Color(), [])
  const slabTop = useMemo(() => ({ a: new THREE.Color(tokens.slabTop), b: new THREE.Color(tokens.slabTopViewed) }), [tokens])
  const dimmed = useMemo(() => ({ top: new THREE.Color(tokens.dimmedTop), side: new THREE.Color(tokens.dimmedSide) }), [tokens])
  const liftDoor = useMemo(() => ({ on: new THREE.Color(tokens.liftDoor), dim: new THREE.Color(tokens.liftDoorDim) }), [tokens])
  const slabSide = useMemo(() => new THREE.Color(tokens.slabSide), [tokens])
  // A thin darker rim on the slab's top edge (and round an atrium), and the floor below showing through an atrium.
  const rim = useMemo(() => {
    const rings = [outline, ...voidsOf(level)]
    const pts = rings.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]!] as const).flat()).map(([x, z]) => new THREE.Vector3(x, 0, z))
    return { geometry: new THREE.BufferGeometry().setFromPoints(pts), material: new THREE.LineBasicMaterial({ color: tokens.slabRim, transparent: true, depthWrite: false }) }
  }, [level, tokens])
  const below = useMemo(() => {
    const lower = data.floors.filter((f) => f.level < level).at(-1)
    const holes = voidsOf(level)
    if (!lower || holes.length === 0) return null
    const geometry = new THREE.ShapeGeometry(holes.map((h) => toShape(h)))
    return { geometry, material: new THREE.MeshBasicMaterial({ color: tokens.voidFloor, toneMapped: false }), y: elevationOf(lower.level) - 0.05 }
  }, [level, tokens])

  useEffect(
    () => () => {
      slabGeometry.dispose()
      slab.forEach((m) => m.dispose())
      rim.geometry.dispose()
      rim.material.dispose()
      below?.geometry.dispose()
      below?.material.dispose()
      items.forEach((i) => {
        i.geometry.dispose()
        i.top.dispose()
        i.side.dispose()
        i.edge?.dispose()
        i.nosing?.dispose()
        i.kiosk?.model.edges.dispose()
        i.kiosk?.model.logo.geometry.dispose()
        i.kiosk?.logoMaterial.dispose()
        i.kiosk?.hit.dispose()
        i.door?.geometry.dispose()
        i.door?.material.dispose()
      })
    },
    [slabGeometry, slab, items, rim, below],
  )

  const onTap = (id: string) => (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6 || anim.current.cur.g < 0.5) return // a drag, or a floor that is leaving
    e.stopPropagation()
    const { selectedRoomId, selectRoom } = useAppStore.getState()
    selectRoom(selectedRoomId === id ? null : id, { focus: selectedRoomId !== id })
  }

  useFrame(() => {
    const a = anim.current
    if (a.epoch !== transition.epoch) {
      // A new transition: remember where everything is now and where it has to go.
      const { view, selectedRoomId, highlightDeptId } = useAppStore.getState()
      const selected = data.rooms.find((r) => r.id === selectedRoomId)
      const shown = view === 'all' || view === level
      const first = a.epoch === -1
      a.epoch = transition.epoch
      a.from = { ...a.cur }
      a.to = {
        offset: shown ? 0 : Math.sign(level - (view as number)) * 5,
        slab: !shown ? 0 : view === 'all' ? allSlab : 1,
        g: shown ? 1 : 0,
        viewed: view === level ? 1 : 0,
      }
      if (first) a.from = { ...a.to }
      for (const it of items) {
        const l = live.current.get(it.room.id)
        if (!l) continue
        const isSel = it.room.id === selectedRoomId
        const dim = !isSel && ((selected && selected.floor === level) || (highlightDeptId && !roomDeptIds(it.room).includes(highlightDeptId)))
        l.from = { ...l.cur }
        l.to = { raise: isSel ? 1 : 0, dim: dim ? 1 : 0 }
        if (first) l.from = { ...l.to }
      }
    }
    const p = transition.p
    const k = easeOutExpo(p)
    // Rooms finish first (about two thirds of the time); a leaving slab fades after them, an arriving slab is solid early.
    const kRoom = easeOutExpo(clamp01(p / 0.66))
    const slabIn = a.to.slab > a.from.slab
    const kSlab = slabIn ? easeOutExpo(clamp01(p / 0.4)) : easeOutExpo(clamp01((p - 0.15) / 0.85))
    const c = a.cur
    c.offset = lerp(a.from.offset, a.to.offset, k)
    c.g = lerp(a.from.g, a.to.g, kRoom)
    c.slab = lerp(a.from.slab, a.to.slab, kSlab)
    c.viewed = lerp(a.from.viewed, a.to.viewed, k)

    if (root.current) {
      root.current.visible = c.g > 0.002 || c.slab > 0.01
      root.current.position.y = c.offset
    }
    floorState.set(level, { offset: c.offset, g: c.g })
    scratch.lerpColors(slabTop.a, slabTop.b, c.viewed)
    slab[0].color.copy(scratch)
    slab[1].color.copy(slabSide)
    setAlpha(slab, c.slab)
    setAlpha([rim.material], c.slab)

    for (const it of items) {
      const l = live.current.get(it.room.id)
      if (!l) continue
      l.cur.raise = lerp(l.from.raise, l.to.raise, k)
      l.cur.dim = lerp(l.from.dim, l.to.dim, k)
      if (it.kiosk) {
        // Machines carry their colours in the vertices, so dimming rewrites them (only when it changes).
        if (Math.abs(l.drawnDim - l.cur.dim) > 0.002) {
          l.drawnDim = l.cur.dim
          setKioskDim(it.kiosk.model, l.cur.dim)
          it.kiosk.logoMaterial.color.lerpColors(it.kiosk.model.logo.color, dimmed.side, l.cur.dim * 0.9)
        }
      } else {
        it.top.color.lerpColors(it.colors.top, dimmed.top, l.cur.dim)
        it.side.color.lerpColors(it.colors.side, dimmed.side, l.cur.dim)
      }
      it.door?.material.color.lerpColors(liftDoor.on, liftDoor.dim, l.cur.dim)
      const sy = c.g * (1 + RISE * l.cur.raise)
      if (l.group) {
        l.group.visible = c.g > 0.002
        l.group.scale.y = Math.max(sy, 0.001)
      }
      roomState.set(it.room.id, { top: c.offset + elevation + it.height * sy, g: c.g })
    }
  })

  return (
    <group ref={root}>
      <mesh geometry={slabGeometry} material={slab} position={[0, elevation - SLAB_THICKNESS, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1} />
      <lineSegments geometry={rim.geometry} material={rim.material} position={[0, elevation + 0.02, 0]} renderOrder={2} />
      {below && <mesh geometry={below.geometry} material={below.material} position={[0, below.y, 0]} rotation={[-Math.PI / 2, 0, 0]} />}
      {items.map((it) => (
        <group key={it.room.id} ref={(g) => {
          const l = live.current.get(it.room.id) ?? { group: null, from: { raise: 0, dim: 0 }, to: { raise: 0, dim: 0 }, cur: { raise: 0, dim: 0 }, drawnDim: 0 }
          l.group = g
          live.current.set(it.room.id, l)
        }} position={[0, elevation, 0]}>
          {it.edge && <lineLoop geometry={it.edge} material={EDGE_MATERIAL} />}
          {it.nosing && <lineSegments geometry={it.nosing} material={NOSING_MATERIAL} />}
          {it.door && <mesh geometry={it.door.geometry} material={it.door.material} />}
          <mesh
            geometry={it.geometry}
            material={it.kiosk ? it.top : [it.top, it.side]}
            rotation={it.rotated ? [-Math.PI / 2, 0, 0] : undefined}
            onClick={it.kiosk ? undefined : onTap(it.room.id)}
          />
          {it.logo && <LogoDecal roomId={it.room.id} spec={it.logo} live={live} />}
          {it.kiosk && (
            <>
              <lineSegments geometry={it.kiosk.model.edges} material={EDGE_MATERIAL} />
              <mesh geometry={it.kiosk.model.logo.geometry} material={it.kiosk.logoMaterial} />
              <mesh geometry={it.kiosk.hit} material={HIT_MATERIAL} position={[it.kiosk.hitAt[0], HIT_HEIGHT / 2, it.kiosk.hitAt[1]]} onClick={onTap(it.room.id)} />
            </>
          )}
        </group>
      ))}
    </group>
  )
}

/** Thin slab kept under the viewed floor when the other floors are hidden. */
function BaseSlab() {
  const { tokens } = usePalette()
  const ref = useRef<THREE.Mesh>(null)
  // The thin base under the viewed floor has the same holes, so an atrium stays open all the way down.
  const view = useAppStore((s) => s.view)
  const geometry = useMemo(() => extrude(outline, 0.15, view === 'all' ? [] : voidsOf(view)), [view])
  useEffect(() => () => geometry.dispose(), [geometry])
  const mats = useMemo(() => makeMaterials(), [])
  const s = useRef({ epoch: -1, from: { alpha: 0, y: 0 }, to: { alpha: 0, y: 0 }, cur: { alpha: 0, y: 0 } })
  useFrame(() => {
    const a = s.current
    if (a.epoch !== transition.epoch) {
      const { view } = useAppStore.getState()
      const first = a.epoch === -1
      a.epoch = transition.epoch
      a.from = { ...a.cur }
      a.to = { alpha: view === 'all' ? 0 : 1, y: (view === 'all' ? 0 : elevationOf(view)) - 0.9 }
      // It is invisible while the whole stack shows, so it never needs to slide into place.
      if (first) a.from = { ...a.to }
      else if (a.from.alpha < 0.05) a.from.y = a.to.y
    }
    const k = easeOutExpo(transition.p)
    a.cur = { alpha: lerp(a.from.alpha, a.to.alpha, k), y: lerp(a.from.y, a.to.y, k) }
    mats[0].color.set(tokens.slabTop)
    mats[1].color.set(tokens.slabSide)
    setAlpha(mats, a.cur.alpha)
    if (ref.current) {
      ref.current.visible = a.cur.alpha > 0.01
      ref.current.position.y = a.cur.y
    }
  })
  return <mesh ref={ref} geometry={geometry} material={mats} rotation={[-Math.PI / 2, 0, 0]} />
}

/** One ink outline and number tag, riding the top of its room. */
function Outline({ room, role }: { room: Room; role: 'in' | 'out' }) {
  const palette = usePalette()
  const { tokens } = palette
  const group = useRef<THREE.Group>(null)
  const matRef = useRef<{ opacity: number } | null>(null)
  const tagRef = useRef<HTMLDivElement>(null)
  // drei's Html drops its content when it mounts in the very first commit (a deep link opens
  // with a room already chosen), so the tag waits one animation frame.
  const invalidate = useThree((s) => s.invalidate)
  const [tagReady, setTagReady] = useState(false)
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      setTagReady(true)
      invalidate()
    })
    return () => cancelAnimationFrame(raf)
  }, [invalidate])
  useEffect(() => invalidate(), [invalidate])
  useFrame(() => {
    const r = roomState.get(room.id)
    const g = r?.g ?? 0
    const k = easeOutExpo(transition.p)
    const alpha = role === 'in' ? (transition.selChanged ? k : 1) * g : transition.selChanged ? (1 - k) * g : 0
    if (group.current) {
      // A machine's outline stays at floor level; blocks carry it on their roof.
      group.current.position.y = room.model ? elevationOf(room.floor) + (floorState.get(room.floor)?.offset ?? 0) + 0.03 : (r?.top ?? 0) + 0.05
      group.current.visible = alpha > 0.01
    }
    if (matRef.current) matRef.current.opacity = alpha
    if (tagRef.current) tagRef.current.style.opacity = String(alpha)
  })
  const points = useMemo(
    () => [...room.polygon, ...room.polygon.slice(0, 1)].map(([x, z]) => new THREE.Vector3(x, 0, z)),
    [room],
  )
  const [cx, cz] = polygonCentroid(room.polygon)
  return (
    <group ref={group}>
      <Line
        points={points}
        color={tokens.ink}
        lineWidth={3}
        transparent
        ref={(l) => { matRef.current = l ? (l.material as unknown as { opacity: number }) : null }}
      />
      {tagReady && (
        <Html
          position={[cx, room.model ? KIOSK_HEIGHT[room.model] * (1 + RISE) + 0.4 : 0.6, cz]}
          center
          zIndexRange={[20, 10]}
          style={{ pointerEvents: 'none' }}
          calculatePosition={(obj, camera, size) => {
            // Same projection as drei's default, then kept at least 8 px inside the canvas.
            const v = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld).project(camera)
            const w = (tagRef.current?.offsetWidth ?? 120) / 2
            const h = (tagRef.current?.offsetHeight ?? 28) / 2
            const x = (v.x * size.width) / 2 + size.width / 2
            const y = (-v.y * size.height) / 2 + size.height / 2
            const lo = (n: number, half: number, max: number) => Math.min(Math.max(n, 8 + half), Math.max(8 + half, max - 8 - half))
            return [lo(x, w, size.width), lo(y, h, size.height)]
          }}
        >
          <div className="room-tag" ref={tagRef}>
            {room.number ?? room.name}
            {room.departmentIds && deptsOf(room).map((d) => <span key={d.id} className="tag-badge" style={{ borderColor: departmentBadgeColor(d.id, palette) }}>{d.letter}</span>)}
          </div>
        </Html>
      )}
    </group>
  )
}

/** The chosen room's outline fades in while the previous room's fades out; both follow their rooms. */
function Selection() {
  const id = useAppStore((s) => s.selectedRoomId)
  const current = data.rooms.find((r) => r.id === id)
  const [pair, setPair] = useState<{ cur: Room | undefined; prev: Room | undefined }>({ cur: current, prev: undefined })
  if (current?.id !== pair.cur?.id) setPair({ cur: current, prev: pair.cur })
  const { cur, prev } = pair
  return (
    <>
      {cur && <Outline key={cur.id} room={cur} role="in" />}
      {prev && prev.id !== cur?.id && <Outline key={`out-${prev.id}`} room={prev} role="out" />}
    </>
  )
}

const CONE_HALF = Math.PI / 6 // the facing cone is 60° wide
const CONE_LENGTH = 6 // metres

/** The "you are here" pin: ink dot with a white ring, a 60° x 6 m facing cone and a soft pulsing halo (the only looping motion). */
function HerePin() {
  const { tokens } = usePalette()
  const here = useAppStore((s) => s.here)
  const showCone = useAppStore((s) => s.hereOpen) // closing the banner leaves just the small pin
  const halo = useRef<THREE.Mesh>(null)
  const group = useRef<THREE.Group>(null)
  const coneTurn = useRef<THREE.Group>(null)
  // The cone is built pointing north (-z); the group around it turns it to the heading, so the geometry is never rebuilt.
  const geo = useMemo(() => {
    const pts: Point[] = [[0, 0]]
    for (let i = 0; i <= 16; i++) {
      const a = -CONE_HALF + (2 * CONE_HALF * i) / 16
      pts.push([Math.sin(a) * CONE_LENGTH, -Math.cos(a) * CONE_LENGTH])
    }
    return {
      cone: new THREE.ShapeGeometry(toShape(pts)),
      ring: new THREE.RingGeometry(0.26, 0.4, 32),
      dot: new THREE.CircleGeometry(0.26, 32),
      halo: new THREE.CircleGeometry(0.42, 32),
    }
  }, [])
  const invalidate = useThree((s) => s.invalidate)
  // Live compass heading, else the scanned poster's direction. The store is read, not subscribed to, so the pin never re-renders.
  useEffect(() => {
    const aim = () => {
      const st = useAppStore.getState()
      const deg = st.compassHeading ?? st.here?.facingDeg ?? 0
      if (coneTurn.current) coneTurn.current.rotation.y = -THREE.MathUtils.degToRad(deg)
    }
    aim()
    invalidate()
    return useAppStore.subscribe((s, prev) => {
      if (s.compassHeading !== prev.compassHeading || s.here !== prev.here) {
        aim()
        invalidate()
      }
    })
  }, [invalidate, here, showCone])
  useFrame(({ clock }) => {
    // The pin rides its floor and grows and shrinks with it.
    if (group.current && here) {
      const f = floorState.get(here.floor)
      const g = f?.g ?? 0
      group.current.visible = g > 0.01
      group.current.position.y = elevationOf(here.floor) + landingLift(here) + 0.15 + (f?.offset ?? 0)
      group.current.scale.setScalar(Math.max(g, 0.001))
    }
    if (!halo.current) return
    if (reducedMotion()) {
      halo.current.scale.setScalar(1.8)
      return
    }
    const p = (clock.elapsedTime % 2.6) / 2.6
    const e = 1 - Math.pow(1 - p, 3)
    halo.current.scale.setScalar(1 + e * 1.8)
    ;(halo.current.material as THREE.MeshBasicMaterial).opacity = 0.3 * (1 - p)
    invalidate()
  })
  if (!here || !geo) return null
  return (
    <group ref={group} position={[here.x, elevationOf(here.floor) + landingLift(here) + 0.15, here.z]}>
      {showCone && (
        <group ref={coneTurn}>
          <mesh geometry={geo.cone} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} renderOrder={5}>
            <meshBasicMaterial color={tokens.youAreHere} transparent opacity={0.25} depthWrite={false} depthTest={false} side={THREE.DoubleSide} toneMapped={false} />
          </mesh>
        </group>
      )}
      <mesh ref={halo} geometry={geo.halo} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.05, 0]} renderOrder={6}>
        <meshBasicMaterial color={tokens.youAreHere} transparent opacity={0.3} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh geometry={geo.ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.1, 0]} renderOrder={7}>
        <meshBasicMaterial color="#ffffff" toneMapped={false} depthTest={false} />
      </mesh>
      <mesh geometry={geo.dot} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.12, 0]} renderOrder={8}>
        <meshBasicMaterial color={PRINT_INK} toneMapped={false} depthTest={false} />
      </mesh>
    </group>
  )
}

const POSTER_W = 1.2 // bigger than a real sign so it reads at map scale
const POSTER_H = 1.6
const POSTER_BOTTOM = 0.8 // metres above the slab
const POSTER_FRAME = 0.08
// A QR-like glyph: 1 = ink module. Three corner finders and a fixed scatter, drawn once on a small canvas (no image files).
const GLYPH = [
  '111010111',
  '101001101',
  '111011111',
  '000101000',
  '110010110',
  '001101001',
  '111000101',
  '101011010',
  '111010111',
]

function glyphTexture(): THREE.CanvasTexture {
  const cell = 16
  const n = GLYPH.length
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = cell * n
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = PRINT_INK
    GLYPH.forEach((row, y) => [...row].forEach((c, x) => c === '1' && ctx.fillRect(x * cell, y * cell, cell, cell)))
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.magFilter = THREE.NearestFilter
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** A flat arrow lying on the floor, 3 m long, pointing north (-z) from the origin; the mesh turns it. */
function arrowGeometry(): THREE.BufferGeometry {
  const hw = 0.17
  const head = 0.6
  const v = [
    [-hw, -0.6], [hw, -0.6], [hw, -2.2], [-hw, -0.6], [hw, -2.2], [-hw, -2.2],
    [-head, -2.2], [head, -2.2], [0, -3],
  ]
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v.flatMap(([x, z]) => [x!, 0, z!]), 3))
  return g
}

/**
 * The poster the person scanned, as a board on the wall in front of the pin, and (during a "face the poster" step)
 * a pink arrow along the first walking direction. Both ride the pin's floor; nothing loops.
 */
function HerePoster() {
  const { tokens } = usePalette()
  const here = useAppStore((s) => s.here)
  const arrowBearing = useAppStore((s) => {
    const st = s.route?.plan.steps[s.route.step]
    return st?.type === 'orient' && st.turn !== 'beside' ? st.bearing : null
  })
  const group = useRef<THREE.Group>(null)
  const assets = useMemo(
    () => ({
      outer: new THREE.PlaneGeometry(POSTER_W + 0.04, POSTER_H + 0.04),
      frame: new THREE.PlaneGeometry(POSTER_W, POSTER_H),
      face: new THREE.PlaneGeometry(POSTER_W - 2 * POSTER_FRAME, POSTER_H - 2 * POSTER_FRAME),
      glyph: new THREE.PlaneGeometry(0.72, 0.72),
      dot: new THREE.CircleGeometry(0.07, 20),
      arrow: arrowGeometry(),
      tex: glyphTexture(),
    }),
    [],
  )
  useEffect(
    () => () => {
      Object.values(assets).forEach((a) => a.dispose())
    },
    [assets],
  )
  const spot = useMemo(() => (here ? posterSpot(here, data) : null), [here])
  useFrame(() => {
    if (!group.current || !here) return
    const f = floorState.get(here.floor)
    const g = f?.g ?? 0
    group.current.visible = g > 0.01
    group.current.position.y = elevationOf(here.floor) + landingLift(here) + (f?.offset ?? 0)
    group.current.scale.setScalar(Math.max(g, 0.001))
  })
  if (!here || !spot) return null
  const layer = (n: number) => ({ polygonOffset: true, polygonOffsetFactor: -n, polygonOffsetUnits: -n })
  return (
    <group ref={group} position={[here.x, elevationOf(here.floor) + landingLift(here), here.z]}>
      <group position={[spot.x - here.x, POSTER_BOTTOM + POSTER_H / 2, spot.z - here.z]} rotation={[0, -THREE.MathUtils.degToRad(here.facingDeg), 0]}>
        <mesh geometry={assets.outer}>
          <meshBasicMaterial color={PRINT_INK} toneMapped={false} side={THREE.DoubleSide} {...layer(1)} />
        </mesh>
        <mesh geometry={assets.frame} position={[0, 0, 0.004]}>
          <meshBasicMaterial color={tokens.youAreHere} toneMapped={false} side={THREE.DoubleSide} {...layer(2)} />
        </mesh>
        <mesh geometry={assets.face} position={[0, 0, 0.008]}>
          <meshBasicMaterial color="#ffffff" toneMapped={false} side={THREE.DoubleSide} {...layer(3)} />
        </mesh>
        <mesh geometry={assets.glyph} position={[0, 0.12, 0.012]}>
          <meshBasicMaterial map={assets.tex} toneMapped={false} side={THREE.DoubleSide} {...layer(4)} />
        </mesh>
        <mesh geometry={assets.dot} position={[0, -0.6, 0.012]}>
          <meshBasicMaterial color={tokens.youAreHere} toneMapped={false} side={THREE.DoubleSide} {...layer(4)} />
        </mesh>
      </group>
      {arrowBearing !== null && (
        <mesh geometry={assets.arrow} position={[0, 0.2, 0]} rotation={[0, -THREE.MathUtils.degToRad(arrowBearing), 0]} renderOrder={5}>
          <meshBasicMaterial color={tokens.youAreHere} transparent opacity={0.9} depthTest={false} side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
      )}
    </group>
  )
}

const RIBBON_HALF = 0.3 // the ribbon is 0.6 m wide

/** Flat triangle strip along a polyline; every segment is a quad, joined by overlapping end caps. */
function ribbonGeometry(points: Point[]): THREE.BufferGeometry | null {
  if (points.length < 2) return null
  const pos: number[] = []
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1]!
    const [bx, bz] = points[i]!
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 0.01) continue
    const dx = (bx - ax) / len
    const dz = (bz - az) / len
    const nx = -dz * RIBBON_HALF
    const nz = dx * RIBBON_HALF
    const sx = dx * RIBBON_HALF
    const sz = dz * RIBBON_HALF
    const p: Point[] = [
      [ax - sx + nx, az - sz + nz], [ax - sx - nx, az - sz - nz],
      [bx + sx + nx, bz + sz + nz], [bx + sx - nx, bz + sz - nz],
    ]
    for (const k of [0, 1, 2, 2, 1, 3]) pos.push(p[k]![0], 0, p[k]![1])
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  return g
}

/** The route: a pink ribbon per floor (shown with that floor), the start pin, the end flag and the lift or stairs outlined. */
function RouteLayer() {
  const { tokens } = usePalette()
  const ribbonColor = useMemo(() => new THREE.Color(tokens.youAreHere).lerp(new THREE.Color(tokens.slabTopViewed), 0.15), [tokens]) // 85% pink over the floor
  const route = useAppStore((s) => s.route)
  const routeTap = useAppStore((s) => s.routeTap)
  const legs = route?.plan.legs
  // A line is drawn only on a same-floor trip: across floors the visitor picks the lift or stairs, so no line fits.
  const oneFloor = !!legs && legs.length === 1
  const ribbons = useMemo(() => (legs ?? []).map((l) => (oneFloor ? ribbonGeometry(l.points) : null)), [legs, oneFloor])
  useEffect(() => () => ribbons.forEach((g) => g?.dispose()), [ribbons])
  const refs = useRef<(THREE.Group | null)[]>([])
  const links = useRef<(THREE.Group | null)[]>([])
  const mats = useRef<(THREE.MeshBasicMaterial | null)[]>([])
  const startRef = useRef<THREE.Group>(null)
  const flagRef = useRef<THREE.Group>(null)
  const flag = useMemo(() => {
    const shape = new THREE.Shape([new THREE.Vector2(0, 3.2), new THREE.Vector2(2.6, 2.6), new THREE.Vector2(0, 2)])
    return { pole: new THREE.CylinderGeometry(0.12, 0.12, 3.4, 8), cloth: new THREE.ShapeGeometry(shape), dot: new THREE.CircleGeometry(0.9, 24), ring: new THREE.RingGeometry(0.9, 1.3, 24) }
  }, [])
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [invalidate, route])

  const at = (i: number, last: boolean) => {
    const leg = legs![i]!
    return last ? leg.points[leg.points.length - 1]! : leg.points[0]!
  }
  useFrame(() => {
    if (!legs) return
    legs.forEach((leg, i) => {
      const f = floorState.get(leg.floor)
      const g = f?.g ?? 0
      const grp = refs.current[i]
      if (grp) {
        grp.visible = g > 0.01
        grp.position.y = elevationOf(leg.floor) + 0.2 + (f?.offset ?? 0)
        grp.scale.set(1, 1, 1)
      }
    })
    // The leg being read is at full strength; the others (seen in the "All" view) are faded.
    const live = useAppStore.getState().route
    const current = live?.plan.steps[live.step]?.leg ?? 0
    mats.current.forEach((m, i) => { if (m) m.opacity = i === current ? 1 : 0.35 })
    // The dashed riser between floors shows only while both floors are on show (the "All" view).
    legs.forEach((leg, i) => {
      const grp = links.current[i]
      if (!grp || !leg.ride) return
      grp.visible = (floorState.get(leg.floor)?.g ?? 0) > 0.99 && (floorState.get(leg.ride.toFloor)?.g ?? 0) > 0.99
    })
    const place = (grp: THREE.Group | null, leg: number, y: number, size = 1) => {
      if (!grp) return
      const f = floorState.get(legs[leg]!.floor)
      const g = f?.g ?? 0
      grp.visible = g > 0.01
      grp.position.y = elevationOf(legs[leg]!.floor) + y + (f?.offset ?? 0)
      grp.scale.setScalar(Math.max(g, 0.001) * size)
    }
    place(startRef.current, 0, 0.25)
    place(flagRef.current, legs.length - 1, ROOM_HEIGHT * (1 + RISE) + 0.1, 1.6)
  })

  if (!route || !legs) return null
  const start = at(0, false)
  const last = legs[legs.length - 1]!.points
  const tip = last[last.length - 1]!
  const before = last[last.length - 2] ?? tip
  const back = Math.hypot(before[0] - tip[0], before[1] - tip[1]) || 1
  // The flag stands a little toward the door, so the room's number tag does not cover it.
  const end: Point = [tip[0] + ((before[0] - tip[0]) / back) * 3, tip[1] + ((before[1] - tip[1]) / back) * 3]
  // While the person is told to change floors, every lift and stairs on the start floor is outlined.
  const current = route.plan.steps[route.step]
  const connectorRooms = new Set(current?.type === 'goFloor' ? current.connectorIds : [])
  return (
    <>
      {legs.map((_leg, i) => {
        const geo = ribbons[i]
        return (
          <group key={i} ref={(g) => { refs.current[i] = g }} visible={false}>
            {geo && (
              <mesh geometry={geo} renderOrder={4}>
                <meshBasicMaterial ref={(m) => { mats.current[i] = m }} color={ribbonColor} transparent depthTest={false} side={THREE.DoubleSide} toneMapped={false} />
              </mesh>
            )}
          </group>
        )
      })}
      {legs.map((leg, i) => {
        const next = legs[i + 1]
        if (!oneFloor || !leg.ride || !next) return null
        const [x, z] = leg.points[leg.points.length - 1]!
        const pts = [new THREE.Vector3(x, elevationOf(leg.floor) + 0.2, z), new THREE.Vector3(x, elevationOf(leg.ride.toFloor) + 0.2, z)]
        return (
          <group key={`link-${i}`} ref={(g) => { links.current[i] = g }} visible={false}>
            <Line points={pts} color={tokens.youAreHere} lineWidth={2} dashed dashSize={1.2} gapSize={0.8} depthTest={false} renderOrder={6} />
          </group>
        )
      })}
      <group ref={startRef} position={[start[0], 0.25, start[1]]}>
        <mesh geometry={flag.ring} rotation={[-Math.PI / 2, 0, 0]} renderOrder={7}>
          <meshBasicMaterial color="#ffffff" depthTest={false} toneMapped={false} />
        </mesh>
        <mesh geometry={flag.dot} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} renderOrder={8}>
          <meshBasicMaterial color={tokens.youAreHere} depthTest={false} toneMapped={false} />
        </mesh>
      </group>
      <group ref={flagRef} position={[end[0], 0, end[1]]}>
        <mesh geometry={flag.pole} position={[0, 1.7, 0]} renderOrder={9}>
          <meshBasicMaterial color={tokens.ink} depthTest={false} toneMapped={false} />
        </mesh>
        <mesh geometry={flag.cloth} renderOrder={9}>
          <meshBasicMaterial color={tokens.youAreHere} depthTest={false} side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
      </group>
      {routeTap && !connectorRooms.has(routeTap.id) && roomById.get(routeTap.id) ? (
        <Outline key={`tap-${routeTap.tick}`} room={roomById.get(routeTap.id)!} role="in" />
      ) : null}
      {[...connectorRooms].map((id) => {
        const room = data.rooms.find((r) => r.id === id)
        return room && id !== route.toId ? <Outline key={`route-${id}`} room={room} role="in" /> : null
      })}
    </>
  )
}

/** Badges for one floor; they fade with that floor's rooms and ride its slide. */
function FloorLabels({ floor }: { floor: number }) {
  const palette = usePalette()
  const zoomedIn = useAppStore((s) => s.zoomedIn)
  const selectedId = useAppStore((s) => s.selectedRoomId)
  const group = useRef<THREE.Group>(null)
  const els = useRef(new Set<HTMLElement>())
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [invalidate, zoomedIn, selectedId])
  const rooms = useMemo(
    () =>
      data.rooms
        .filter((r) => r.floor === floor)
        .map((room) => ({
          room,
          // Big rooms, and the lifts and stairs (their glyph badge shows at the default zoom), are always labelled.
          big: polygonArea(room.polygon) >= BIG_ROOM_AREA || room.type === 'stairs' || room.type === 'elevator',
          at: polygonCentroid(room.polygon),
          letters: roomDeptIds(room).flatMap((id) => data.departments.find((d) => d.id === id) ?? []).map((d) => ({ letter: d.letter, color: departmentBadgeColor(d.id, palette) })),
        })),
    [floor, palette],
  )
  useFrame(() => {
    const f = floorState.get(floor)
    if (group.current) group.current.position.y = f?.offset ?? 0
    const o = String(f?.g ?? 0)
    for (const el of els.current) {
      if (el.isConnected) el.style.opacity = o
      else els.current.delete(el)
    }
  })
  const y = elevationOf(floor) + ROOM_HEIGHT + 0.1
  const yOf = (room: Room) => (room.model ? elevationOf(floor) + KIOSK_HEIGHT[room.model] + 0.1 : room.type === 'stairs' ? stairY : y)
  const stairY = elevationOf(floor) + ROOM_HEIGHT * STAIR_HEIGHT_RATIO + 0.1
  return (
    <group ref={group}>
      {rooms.map(({ room, big, at, letters }) => {
        if (room.id === selectedId || !(big || zoomedIn)) return null
        const keep = (e: HTMLElement | null) => {
          if (!e) return
          els.current.add(e)
          // A badge that mounts after the last frame (drei's Html attaches it a tick later) would stay invisible until the
          // next frame; so give it its floor's opacity now.
          e.style.opacity = String(floorState.get(floor)?.g ?? 0)
        }
        // A roof logo already says what the room is, and the badge would cover it.
        const badge = letters.length ? (
          <span ref={keep} className="map-badges" style={{ opacity: 0 }}>
            {letters.map((l) => <span key={l.letter} className="map-badge" style={{ borderColor: l.color }}>{l.letter}</span>)}
          </span>
        ) : hasIcon(room.type) && !(room.logo && !room.model) ? (
          <span ref={keep} className="map-icon" style={{ opacity: 0 }}><FacilityIcon type={room.type} /></span>
        ) : null
        return badge && (
          <Html key={room.id} position={[at[0], yOf(room), at[1]]} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
            {badge}
          </Html>
        )
      })}
    </group>
  )
}

/** Labels of the floor on show; the floor just left keeps its labels until they have faded with its rooms. */
function Labels() {
  const view = useAppStore((s) => s.view)
  const [pair, setPair] = useState<{ cur: FloorView; prev: FloorView | null }>({ cur: view, prev: null })
  if (view !== pair.cur) setPair({ cur: view, prev: pair.cur })
  useFrame(() => {
    if (pair.prev !== null && transition.p >= 1) setPair((s) => (s.prev === null ? s : { ...s, prev: null }))
  })
  return (
    <>
      {pair.prev !== null && pair.prev !== 'all' && <FloorLabels key={pair.prev} floor={pair.prev} />}
      {pair.cur !== 'all' && <FloorLabels key={pair.cur} floor={pair.cur} />}
    </>
  )
}

type Rect = { left: number; right: number; top: number; bottom: number }

/** The free screen area, which depends on what covers the bottom: nothing, the peek card or the full card. */
function freeRect(w: number, h: number, card: 'none' | 'peek' | 'full', peekH: number): Rect {
  const bottom = card === 'full' ? h * (1 - FULL_SHEET) - 24 : card === 'peek' ? h - peekH - 8 : h - INSET_BOTTOM
  return { left: INSET_LEFT, right: w - INSET_RIGHT, top: INSET_TOP, bottom: Math.max(bottom, INSET_TOP + 120) }
}

const fitCam = new THREE.PerspectiveCamera(FOV, 1, 1, 900)
const fitPoint = new THREE.Vector3()

/**
 * Camera distance (and the picture shift in px) that puts the whole building, or the one floor,
 * inside `rect`, measured by projecting its outline through the real camera.
 */
function fitPose(view: FloorView, azimuth: number, polar: number, w: number, h: number, rect: Rect) {
  const single = view !== ('all' as FloorView)
  const y0 = single ? elevationOf(view as number) : 0
  const y1 = (single ? y0 : topElevation) + ROOM_HEIGHT * (1 + RISE) + 0.3
  const target = new THREE.Vector3(center.x, single ? y0 + 1 : topElevation / 2 + 1, center.z)
  fitCam.aspect = w / h
  fitCam.updateProjectionMatrix()
  const pts = outline.flatMap(([x, z]) => [new THREE.Vector3(x, y0, z), new THREE.Vector3(x, y1, z)])
  const measure = (dist: number) => {
    fitCam.position.set(
      target.x + dist * Math.sin(polar) * Math.sin(azimuth),
      target.y + dist * Math.cos(polar),
      target.z + dist * Math.sin(polar) * Math.cos(azimuth),
    )
    fitCam.lookAt(target)
    fitCam.updateMatrixWorld()
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const p of pts) {
      fitPoint.copy(p).project(fitCam)
      const px = ((fitPoint.x + 1) / 2) * w
      const py = ((1 - fitPoint.y) / 2) * h
      minX = Math.min(minX, px); maxX = Math.max(maxX, px)
      minY = Math.min(minY, py); maxY = Math.max(maxY, py)
    }
    return { minX, maxX, minY, maxY }
  }
  const fits = (dist: number) => {
    const m = measure(dist)
    return m.maxX - m.minX <= rect.right - rect.left && m.maxY - m.minY <= rect.bottom - rect.top
  }
  let lo = 20
  let hi = 600
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) hi = mid
    else lo = mid
  }
  const m = measure(hi)
  return {
    dist: hi,
    shiftX: (rect.left + rect.right) / 2 - (m.minX + m.maxX) / 2,
    shiftY: (rect.top + rect.bottom) / 2 - (m.minY + m.maxY) / 2,
  }
}

const HERE_DIST = 46 // metres from the target: the lobby, the rooms around it and the corridor ahead (22 m filled the view with the first wall)
const HERE_POLAR = (40 * Math.PI) / 180 // 40° from straight down = looking about 50° down
const HERE_AHEAD = 7 // the camera aims this far ahead of the pin, so most of the view is what is in front
const HERE_TOP = 216 // below the banner, until the banner itself can be measured

/** The camera for a QR spot: behind the pin, looking the way the scanner faces, centred a little ahead of it. */
function herePose(here: { x: number; z: number; floor: number; facingDeg: number; landing?: boolean }, w: number, h: number, rect: Rect) {
  const f = THREE.MathUtils.degToRad(here.facingDeg)
  // The banner grows with a long place name or Thai text, so the picture starts under where it really ends.
  const banner = document.querySelector('.here-banner')?.getBoundingClientRect().bottom
  const top = Math.min(Math.max(rect.top, banner !== undefined ? banner + 12 : HERE_TOP), rect.bottom - 120)
  const tx = here.x + Math.sin(f) * HERE_AHEAD
  const tz = here.z - Math.cos(f) * HERE_AHEAD
  const ty = elevationOf(here.floor) + landingLift(here) + 1
  // The picture shifts so the pin sits in the lower part of the free area (the view ahead above it).
  fitCam.aspect = w / h
  fitCam.updateProjectionMatrix()
  fitCam.position.set(tx + HERE_DIST * Math.sin(HERE_POLAR) * Math.sin(-f), ty + HERE_DIST * Math.cos(HERE_POLAR), tz + HERE_DIST * Math.sin(HERE_POLAR) * Math.cos(-f))
  fitCam.lookAt(tx, ty, tz)
  fitCam.updateMatrixWorld()
  fitPoint.set(here.x, elevationOf(here.floor) + landingLift(here), here.z).project(fitCam)
  const px = ((fitPoint.x + 1) / 2) * w
  const py = ((1 - fitPoint.y) / 2) * h
  return {
    az: -f,
    polar: HERE_POLAR,
    dist: HERE_DIST,
    tx,
    tz,
    ty,
    shiftX: (rect.left + rect.right) / 2 - px,
    shiftY: top + (rect.bottom - top) * 0.7 - py,
  }
}

function Rig() {
  const ref = useRef<CameraControlsImpl | null>(null)
  const [attached, setAttached] = useState(false)
  const size = useThree((s) => s.size)
  const invalidate = useThree((s) => s.invalidate)
  const view = useAppStore((s) => s.view)
  const hasRoom = useAppStore((s) => s.selectedRoomId !== null)
  const hereSheet = useAppStore((s) => s.hereOpen && s.here !== null && s.route === null && s.selectedRoomId === null)
  const snap = useAppStore((s) => s.snap)
  const peekH = useAppStore((s) => s.peekH)
  const ready = size.width > 0 && size.height > 0
  const w = size.width || 1
  const h = size.height || 1
  // Reference distances with nothing covering the map: the zoom limit and the "zoomed in" test.
  const allDist = useMemo(() => fitPose('all', 0.15, 0.6, w, h, freeRect(w, h, 'none', 0)).dist, [w, h])
  const floorDist = useMemo(() => fitPose(1, 0.15, 0.65, w, h, freeRect(w, h, 'none', 0)).dist, [w, h])
  const started = useRef(false)
  const zoomed = useRef(false)
  const shift = useRef({ x: 0, y: 0, jump: true })
  const offset = useRef({ x: 0, y: 0 })

  // A glide driven by the shared transition value; null when the camera moves on its own.
  const glide = useRef<null | {
    az: number; polar: number; dist: number; tx: number; ty: number; tz: number
    from: { az: number; polar: number; dist: number; tx: number; ty: number; tz: number }
    k0: number; sx0: number; sy0: number
  }>(null)
  const focus = useAppStore((s) => s.focus)
  const lastFocus = useRef(0)
  const lastView = useRef<FloorView | null>(null)
  // True while the camera sits in the QR view (until the person moves it or another view is asked for).
  const inHere = useRef(false)

  useEffect(() => {
    const c = ref.current
    if (!c || !ready) return
    // Dev-only handle so browser tests can read the camera.
    if (import.meta.env.DEV) {
      Object.assign(window, { __rig: c, __store: useAppStore })
    }
    const animate = started.current && !reducedMotion()
    const first = !started.current
    started.current = true
    c.minDistance = 18
    c.maxDistance = allDist * 1.2
    c.minPolarAngle = 0.12
    c.maxPolarAngle = 1.5
    c.setBoundary(new THREE.Box3(new THREE.Vector3(bounds.minX - 10, -3, bounds.minZ - 10), new THREE.Vector3(bounds.maxX + 10, topElevation + 8, bounds.maxZ + 10)))
    const newFocus = focus !== null && focus.tick !== lastFocus.current
    if (focus && newFocus) lastFocus.current = focus.tick
    const viewChanged = view !== lastView.current
    lastView.current = view
    const single = view !== ('all' as FloorView)
    // A new view picks the standard tilt; a re-fit (resize, card moved) keeps the user's angles.
    const azimuth = newFocus && focus?.azimuth !== undefined ? focus.azimuth : first ? 0.15 : c.azimuthAngle
    const polar0 = first || viewChanged || newFocus ? (single ? 0.65 : 0.6) : c.polarAngle
    const card = hasRoom ? (snap === 'full' ? 'full' : 'peek') : hereSheet ? 'peek' : 'none'
    if (newFocus) inHere.current = Boolean(focus?.here)
    else if (viewChanged) inHere.current = false
    const hereNow = useAppStore.getState().here
    const hp = inHere.current && hereNow ? herePose(hereNow, w, h, freeRect(w, h, card, peekH)) : null
    const fit = hp ? { dist: hp.dist, shiftX: hp.shiftX, shiftY: hp.shiftY } : fitPose(view, azimuth, polar0, w, h, freeRect(w, h, card, peekH))
    const polar = hp ? hp.polar : polar0
    const tgt = hp ? { x: hp.tx, z: hp.tz } : { x: center.x, z: center.z }
    const ty = hp ? hp.ty : single ? elevationOf(view as number) + 1 : topElevation / 2 + 1
    shift.current = { x: fit.shiftX, y: fit.shiftY, jump: !animate }
    if (animate && transition.p < 0.5) {
      // Same frame, same curve as the floors and the room: the camera reads the shared progress too.
      const t = c.getTarget(new THREE.Vector3())
      glide.current = {
        az: hp ? hp.az : azimuth, polar, dist: fit.dist, tx: tgt.x, ty, tz: tgt.z,
        from: { az: c.azimuthAngle, polar: c.polarAngle, dist: c.distance, tx: t.x, ty: t.y, tz: t.z },
        k0: easeOutExpo(transition.p), sx0: offset.current.x, sy0: offset.current.y,
      }
      invalidate()
    } else {
      glide.current = null
      void c.rotateTo(hp ? hp.az : azimuth, polar, animate)
      void c.dollyTo(fit.dist, animate)
      void c.moveTo(tgt.x, ty, tgt.z, animate)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- allDist follows the size
  }, [attached, view, ready, w, h, focus, hasRoom, hereSheet, snap, peekH])

  useEffect(() => {
    const c = ref.current
    if (!c) return
    const stop = () => {
      glide.current = null
      inHere.current = false
      useAppStore.getState().markMoved() // shows "Back to where I am" while a QR view is open
    }
    c.addEventListener('controlstart', stop)
    return () => c.removeEventListener('controlstart', stop)
  }, [attached])

  useFrame(({ camera, size: sz }, dt) => {
    const c = ref.current
    if (!c) return
    const near = c.distance < floorDist * 0.8
    if (near !== zoomed.current) {
      zoomed.current = near
      useAppStore.getState().setZoomedIn(near)
    }
    // Shift the picture so the fitted map sits in the free area; eases when the card moves.
    const o = offset.current
    const t = shift.current
    let x = t.jump ? t.x : ease(o.x, t.x, 9, dt)
    let y = t.jump ? t.y : ease(o.y, t.y, 9, dt)
    const g = glide.current
    if (g) {
      const k = clamp01((easeOutExpo(transition.p) - g.k0) / (1 - g.k0 || 1))
      const f = g.from
      let da = g.az - f.az
      da = Math.atan2(Math.sin(da), Math.cos(da)) // the short way round
      void c.rotateTo(f.az + da * k, lerp(f.polar, g.polar, k), false)
      void c.dollyTo(lerp(f.dist, g.dist, k), false)
      void c.moveTo(lerp(f.tx, g.tx, k), lerp(f.ty, g.ty, k), lerp(f.tz, g.tz, k), false)
      x = lerp(g.sx0, t.x, k)
      y = lerp(g.sy0, t.y, k)
      if (transition.p >= 1) glide.current = null
    }
    if ((x !== o.x || y !== o.y || !camera.view?.enabled) && camera instanceof THREE.PerspectiveCamera) {
      o.x = x
      o.y = y
      camera.setViewOffset(sz.width, sz.height, -x, -y, sz.width, sz.height)
    }
  })

  return (
    <CameraControls
      ref={(inst) => {
        ref.current = inst
        setAttached(inst !== null)
      }}
      makeDefault
      smoothTime={0.3}
      draggingSmoothTime={0.08}
      truckSpeed={1.2}
      touches={{
        one: CameraControlsImpl.ACTION.TOUCH_ROTATE,
        two: CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK,
        three: CameraControlsImpl.ACTION.TOUCH_TRUCK,
      }}
    />
  )
}

/** Demand rendering: any store change or unfinished ease asks for another frame. */
function FrameBridge({ onReady }: { onReady: () => void }) {
  const invalidate = useThree((s) => s.invalidate)
  const clock = useThree((s) => s.clock)
  const getThree = useThree((s) => s.get)
  // Dev-only: lets browser tests render a frame and read the canvas back right away.
  if (import.meta.env.DEV) Object.assign(window, { __getThree: getThree })
  useEffect(() => {
    // After an idle spell the first frame would see a huge delta and finish every glide at once;
    // consuming the clock here makes it see only the time since this wake-up.
    const wake = () => {
      clock.getDelta()
      invalidate()
    }
    setFrameRequester(wake)
    // A change of floor, room, department highlight or camera target starts one shared transition.
    const unsub = useAppStore.subscribe((s, prev) => {
      const viewChanged = s.view !== prev.view
      const selChanged = s.selectedRoomId !== prev.selectedRoomId
      if (viewChanged || selChanged || s.highlightDeptId !== prev.highlightDeptId || s.focus !== prev.focus) {
        startTransition(viewChanged ? 0.45 : 0.3, viewChanged, selChanged)
      }
      wake()
    })
    wake()
    return () => {
      unsub()
      setFrameRequester(() => {})
    }
  }, [invalidate, clock])
  const reported = useRef(false)
  useFrame((_, dt) => {
    stepTransition(dt)
    // The first frame is drawn right after this callback: the placeholder can start fading out.
    if (!reported.current) {
      reported.current = true
      onReady()
    }
  })
  return null
}

export default function BuildingScene({ onReady }: { onReady: () => void }) {
  const t = useT()
  const { name } = usePalette()
  return (
    <Canvas
      className="scene"
      role="img"
      aria-label={t('mapCanvasLabel')}
      frameloop="demand"
      dpr={[1, 3]}
      camera={{ position: [0, 120, 200], fov: FOV, near: 1, far: 900 }}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      onPointerMissed={() => useAppStore.getState().selectRoom(null)}
    >
      <FrameBridge onReady={onReady} />
      <BaseSlab />
      {/* A floor's materials and machines are built with their colours, so a change of light or dark builds the floors again. */}
      {data.floors.map((f) => (
        <FloorLayer key={`${name}-${f.level}`} level={f.level} />
      ))}
      <Selection />
      <HerePin />
      <HerePoster />
      <RouteLayer />
      <Labels />
      <Rig />
    </Canvas>
  )
}
