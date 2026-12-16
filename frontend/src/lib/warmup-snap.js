// Where one warm-up rung lands on the bar. Kept apart from lib/warmup-ramp.js because history.js
// needs it too (rerampWarmups re-aims a generated block when the work weight moves) and
// warmup-ramp.js already imports history.js.
import { ownedFloor, roundRecommendation } from './dumbbells.ts'

const EPS = 1e-9
const tidy = x => Math.round(x * 1000) / 1000

/**
 * `x` rounded DOWN to something loadable. `grid` is what the rest of the app snaps to
 * (plates.js dropGrid): a number is the exercise's step, a list is the dumbbells or the machine
 * stack you own, and a function is the gym's own plates (the heaviest load at or under `x`).
 * Down, never up: a rung a notch light costs nothing, a notch heavy is a plate to strip.
 */
export function snapDown(x, grid) {
  if (!(x > 0)) return 0
  if (typeof grid === 'function') return tidy(grid(x))
  if (Array.isArray(grid)) return tidy(ownedFloor(grid, x))
  const step = Number(grid) > 0 ? Number(grid) : 2.5
  return tidy(Math.floor(x / step + EPS) * step)
}

// Configured inventories carry their unit. Native steps and plate functions keep their own grid.
export const rampWeights = grid => Array.isArray(grid) ? grid : grid?.weights

// A fixed-bar rack can have a different lightest bar from the plate-loading default.
export function snapRung(x, work, grid, floor, pick) {
  const stock = rampWeights(grid)
  const bar = floor > 0 && stock && !stock.includes(floor) ? stock[0] ?? 0 : floor
  const target = stock ? roundRecommendation(x, grid.unit) : x
  const w = Math.min(work, Math.max(0, bar, snapDown(target, stock ?? grid)))
  if (pick) Object.assign(pick, { target, choice: w > target ? 'minimum' : 'down' })
  return w
}

export function assistanceRung(x, work, grid, pick) {
  const stock = rampWeights(grid)
  if (stock) {
    const target = roundRecommendation(x, grid.unit)
    const up = stock.find(w => w > 0 && w >= target - EPS)
    if (pick) Object.assign(pick, { target, choice: up == null ? 'maximum' : 'up' })
    return up ?? stock.at(-1) ?? work
  }
  const up = typeof grid === 'function' ? grid(x) : tidy(Math.max(1, Math.ceil(x / grid - EPS)) * grid)
  if (pick) Object.assign(pick, { target: x, choice: up < x ? 'maximum' : 'up' })
  return Math.max(work, up)
}

// A bare bar uses the floor. Zero percent on a weighted bodyweight lift is the body alone.
export function rungWeight(rung, work, grid, floor = 0, assisted = false, pick) {
  if (assisted) return assistanceRung(work * (2 - (rung.wp || 0) / 100), work, grid, pick)
  if (!(work > 0)) return 0
  if (rung.wb) return snapRung(0, work, grid, floor, pick)
  const pct = Number(rung.wp)
  if (!(pct > 0)) return 0
  return snapRung(work * pct / 100, work, grid, floor, pick)
}

/** Whether a set row was made from a rung (a generated or a saved warm-up), not by halving. */
export const isRungRow = row => !!row && (row.wb === true || Number.isFinite(row.wp))
