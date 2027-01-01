import type { Department } from '../data/types'
import { deptColor } from '../theme/colors'
import { usePalette } from '../theme/usePalette'

/** Letter badge outlined in the department color; color is never the only cue. */
export function DeptBadge({ dept, size = 18 }: { dept: Department; size?: number }) {
  const palette = usePalette()
  const color = deptColor(dept, palette)?.badge ?? palette.tokens.muted
  return (
    <span className="dept-badge" style={{ width: size, height: size, borderColor: color, fontSize: size * 0.6 }} aria-hidden="true">
      {dept.letter}
    </span>
  )
}
