// Read actual work in its original context. Never use the routine-biased, compressed
// "last session" rows here: a skipped first set must leave a hole in the evidence.
import type { Entry, SetRow, State, Workout } from '../types/model.ts'
import type { ExerciseCfg, Observation, Resistance, Side } from '../types/training.ts'
import { canonicalExId, EXIDX, isAssisted, isLoadedEq } from './exercises.ts'
import { mergedInto } from './exercise-merge.js'
import { isBw, isPerSide, modeOf, repStep } from './history/modes.ts'
import { climbsRange, normalizeRepRange } from './rep-range.js'
import { entryExcluded } from './history/lookups.ts'
import { isSideSet, isWarmupRow, setType } from './workout-model.ts'
import { allReadings, readingAt } from './weigh-ins.js'
import { bodyLoadOf } from './bw-load.js'
import { onLifter } from './structuralBalance.js'
import { entryAs, entryDbLoad } from './dumbbells.ts'

export const exerciseKey = (S: Partial<State>, id: string): string => canonicalExId(mergedInto(S, canonicalExId(id)))

// A transition keeps the destination's count. Stage one can still inherit standalone growth.
export function enteringGroupStage({ group }: ExerciseCfg, previous: Entry['group']) {
  return group && group.stage > 1 && (previous?.stage !== group.stage ||
    JSON.stringify(previous.context) !== JSON.stringify(group.context))
}

/** Effective bounds per limb. Odd totals cannot represent a whole number on both limbs. */
export function repBounds(cfg: ExerciseCfg, policy = cfg.prog): [number, number] | null {
  const step = repStep(cfg)
  const bw = isBw(cfg)
  const { reps, repsMin } = cfg
  if (reps == null || !Number.isInteger(reps) || reps <= 0 || reps % step) return null
  const range = !bw && repsMin == null && climbsRange(policy) ? normalizeRepRange(reps, repsMin, step) : cfg
  const lo = bw ? reps : range.repsMin ?? reps
  const hi = bw ? cfg.repsMax ?? reps : range.reps!
  return Number.isInteger(lo) && Number.isInteger(hi) && !(lo % step || hi % step) && lo > 0 && hi >= lo && hi <= PLAN_MAX_REPS
    ? [lo / step, hi / step] : null
}

export function resistanceOf(cfg: ExerciseCfg): Resistance {
  const ex = EXIDX[cfg.id!]
  const full = ex?.fullBody ?? (bodyLoadOf(ex)?.share === 1)
  if (isAssisted(cfg)) return full ? 'assisted' : 'unknownHelp'
  if (isBw(cfg)) return full ? 'body' : 'unweighted'
  if (ex?.eq === 'weighted' || ex?.eq === 'body weight' || full) return full && (ex?.fullBody || onLifter({ id: cfg.id })) ? 'weighted' : 'unknown'
  if (ex && !ex.custom && !isLoadedEq(ex)) return 'unweighted'
  return 'external'
}
export const unweighted = (kind: Resistance) => kind === 'body' || kind === 'unweighted'
export const helps = (kind: Resistance) => kind === 'assisted' || kind === 'unknownHelp'
export const shapeOf = (e: Entry) => ({ ...e.target, id: e.id })
export const meaningOf = (e: Entry): Resistance => e.planned?.resistance ?? resistanceOf(shapeOf(e))

// Before Start, preview the same reading an exposure beginning now would freeze.
export function massAt(S: Partial<State>, workout: Partial<Workout> = S.active ?? { start: Date.now() }): number | null {
  const { bw, mass, exposureStart, start } = workout
  if (typeof bw === 'number' && Number.isFinite(bw) && bw > 0) return bw
  if ('mass' in workout) return typeof mass === 'number' && Number.isFinite(mass) && mass > 0 ? mass : null
  const at = exposureStart ?? start
  if (at == null) return null
  // Display order puts untimed readings first. Their actual measurement time is noon.
  let latest = -Infinity, stamp = 0, weight = null
  for (const r of allReadings(S.bodyweight)) {
    const measured = readingAt(r.d, r.at)
    const age = at - measured
    if (!Number.isFinite(r.w) || r.w <= 0 || !(age >= 0 && age <= 30 * 86400000)) continue
    if (measured > latest || (measured === latest && (r.t ?? 0) >= stamp)) {
      latest = measured
      stamp = r.t ?? 0
      weight = r.w
    }
  }
  return weight
}

export const PLAN_MAX_SETS = 50
export const PLAN_MAX_REPS = 1000

export const ordinary = (row: SetRow) => !isWarmupRow(row) && setType(row) === 'straight'

// Saved rows have no planned position unless the original Finish assigned one.
export function indexedWork(sets: SetRow[]) {
  const rows: SetRow[] = []
  for (const row of sets) {
    if (!row || !ordinary(row)) continue
    const i = row.workIndex
    if (i != null && Number.isInteger(i) && i >= 0 && i < PLAN_MAX_SETS) rows[i] = row
  }
  return rows
}

export const validLoad = (w: unknown): w is number => typeof w === 'number' && Number.isFinite(w) && w >= 0

/** A single side for Forecast, otherwise the weaker completed equal-load pair. */
export function actual(row?: SetRow, side?: Side): { w: number; r: number } | null {
  if (!row || !ordinary(row)) return null
  if (isSideSet(row)) {
    if (side) return actual(row.sides[side])
    const l = actual(row.sides.L), r = actual(row.sides.R)
    return l && r && l.w === r.w ? { w: l.w, r: Math.min(l.r, r.r) } : null
  }
  const { w, r } = row
  return !side && row.done === true && validLoad(w) && r != null && Number.isInteger(r) && r > 0 ? { w, r } : null
}

export function workFact(e: Entry, row: SetRow | undefined, mass: number | null, side?: Side) {
  if (isSideSet(row) !== isPerSide(e.target)) return null
  const a = actual(row, side)
  return a && meaningOf(e) === 'assisted' && mass != null && a.w >= mass ? null : a
}

/** Only for accepted workFact observations that used the weaker equal-load limb. */
export function observation(row: SetRow, set: number, w: number, r: number, d?: string): Observation {
  const side = isSideSet(row) && row.sides.L.r !== row.sides.R.r ? (row.sides.L.r === r ? 'L' : 'R') : null
  return { set, w, r, ...(d != null ? { d } : {}), ...(side ? { side } : {}) }
}

/** Missing ordinals and partial pairs must fail an all-work test, even in a sparse array. */
export function allRequired(e: Entry, count: number, goal: number, mass: number | null = null) {
  if (!Number.isInteger(count) || count < 1 || !(goal > 0)) return false
  const rows = indexedWork(e.sets)
  for (let i = 0; i < count; i++) {
    const row = rows[i], a = workFact(e, row, mass)
    if (!a || a.r < goal) return false
    if (helps(meaningOf(e)) && (a.w !== row?.floor || a.w !== rows[0]?.floor)) return false
  }
  return true
}

export const originalBounds = (e: Entry) => repBounds({
  id: e.id, side: e.target?.side, bodyweight: e.target?.bodyweight,
  reps: e.planned?.reps, repsMin: e.planned?.repsMin, repsMax: e.planned?.repsMax,
}, e.planned?.policy)

// Called on the same exercise/meaning after priorWork's selection.
export function compatible(e: Entry, current: Entry) {
  const a = originalBounds(e), b = originalBounds(current)
  return e.planned?.policy === 'adp' && current.planned?.policy === 'adp' &&
    e.planned.first === current.planned.first && !!a && !!b && a[0] === b[0] && a[1] === b[1]
}

export function eligible(w: Workout, e: Entry) {
  return !entryExcluded(w, e) && !e.deload && modeOf(shapeOf(e)) === 'reps'
}

export function canProgress(w: Workout, e: Entry) {
  return eligible(w, e) && !w.lighter && !e.override && !e.sessionTarget
}

export function comparable(a: Entry, b: Entry) {
  return isPerSide(a.target) === isPerSide(b.target) && meaningOf(a) === meaningOf(b) &&
    (entryDbLoad(a) === 'as') === (entryDbLoad(b) === 'as')
}

export function priorWork(S: Partial<State>, current: Entry, before: number) {
  const key = exerciseKey(S, current.id)
  const db = entryDbLoad(current)
  const prior = []
  for (const w of S.workouts || []) {
    const at = w.completedAt ?? w.end
    if ((w.id != null && w.id === S.active?.id) || at == null || !Number.isFinite(at) || !(at < before)) continue
    const e = w.entries.find(x => exerciseKey(S, x.id) === key)
    if (!e || !eligible(w, e) || !comparable(e, current)) continue
    prior.push({ at, workout: w, mass: massAt(S, w), entry: entryAs(e, db) })
  }
  return prior.sort((a, b) => b.at - a.at)
}
