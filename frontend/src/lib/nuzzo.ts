// Nuzzo et al. mean repetitions to failure at 15–95% in five-point steps, then 100%.
import type { Entry, State } from '../types/model.ts'
import type { Observation, Resistance, Side } from '../types/training.ts'
import { builtinById, canonicalExId, EXIDX, isCustomEx, mediaSourceOf } from './exercises.ts'
import { canonicalMuscle } from './muscles.ts'
import { exerciseKey, massAt, meaningOf, indexedWork, observation, priorWork, resistanceOf, unweighted, validLoad, workFact } from './work-evidence.ts'

const general = [87.79, 72.75, 60.48, 50.50, 42.37, 35.75, 30.37, 25.99, 22.43, 19.53, 17.11, 14.80, 12.37, 9.75, 7.15, 4.94, 3.28, 1]
const bench = [127.49, 100.02, 78.88, 62.62, 50.10, 40.45, 33.01, 27.25, 22.79, 19.34, 16.59, 14.08, 11.51, 8.82, 6.23, 4.11, 2.59, 1]
const leg = [100.30, 87.62, 76.41, 66.47, 57.67, 49.87, 42.96, 36.86, 31.47, 26.74, 22.59, 18.96, 15.79, 13.05, 10.69, 8.69, 7.04, 1]
const smithLegPress = '0760'
function curve(id: string) {
  const key = canonicalExId(id)
  if (key === '0025' || key === '3310' || key === '6813') return bench
  const ex = EXIDX[key]
  return key === smithLegPress || (ex?.mk === 'leg-press' && ex.bp === 'upper legs') ? leg : general
}

export function capacityAt(id: string, p: number) {
  if (!(p >= 0.15 && p <= 1)) return null
  const ys = curve(id)
  const x = p * 20 - 3, i = Math.min(Math.floor(x), ys.length - 2)
  return ys[i]! + (x - i) * (ys[i + 1]! - ys[i]!)
}

export function fractionAt(id: string, capacity: number) {
  const ys = curve(id)
  if (!(capacity >= 1 && capacity <= ys[0]!)) return null
  const i = Math.max(1, ys.findIndex(r => r <= capacity))
  return (i + 2 + (ys[i - 1]! - capacity) / (ys[i - 1]! - ys[i]!)) / 20
}

export function median(values: number[]) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const m = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2
}

export function effectiveLoad(kind: Resistance, w: number, mass: number | null) {
  if (!validLoad(w)) return null
  if (kind === 'external') return w
  if (mass == null) return null
  if (kind === 'assisted') {
    if (!(mass > w)) return null
    // Subtract close decimal weights as integers only when both round-trip exactly.
    const body = Math.round(mass * 1000), help = Math.round(w * 1000)
    return body / 1000 === mass && help / 1000 === w ? (body - help) / 1000 : mass - w
  }
  return kind === 'body' || kind === 'weighted' ? mass + w : null
}

export function enteredLoad(kind: Resistance, load: number, mass: number | null) {
  if (kind === 'external') return load
  if (mass == null) return null
  if (kind === 'assisted') return mass - load
  return kind === 'body' || kind === 'weighted' ? load - mass : null
}

const cutoff = (S: State) => S.active?.exposureStart ?? S.active?.start ?? Date.now()
type Prior = ReturnType<typeof priorWork>

// Select before conversion. An estimate outside the curve can't reach back to a fourth workout.
function recent(S: State, kind: Resistance, prior: Prior, ordinal: number, side?: Side) {
  const after = cutoff(S) - 42 * 86400000
  const out = []
  for (const { entry, mass, at, workout } of prior) {
    if (at < after || out.length === 3) break
    const row = indexedWork(entry.sets)[ordinal]
    const a = workFact(entry, row, mass, side)
    if (!a) continue
    out.push({ ...a, load: effectiveLoad(kind, a.w, mass), row, d: workout.d })
  }
  return out
}

// A catalogue copy has independent history. Its translated name cannot tell us
// whether to subtract assistance or whether a dip moves the whole body.
function forecastResistance(e: Entry) {
  const ex = EXIDX[e.id]
  const source = mediaSourceOf(ex)
  if (!ex || !source || EXIDX[source.id] !== source || ex.eq !== source.eq || ex.bp !== source.bp ||
      ex.tg !== source.tg || ex.mk !== source.mk || ex.assisted !== source.assisted ||
      ex.fullBody != null || e.target?.assisted != null) return meaningOf(e)
  const kind = resistanceOf({ ...e.target, id: source.id })
  return kind === 'assisted' || source.eq === 'weighted' ? kind : meaningOf(e)
}

// A Smith leg press copy has its own history. Only its forecast curve follows the
// catalogue source, even after the edit sheet normalises "quads" to "quadriceps".
function forecastCurveId(id: string, kind: Resistance) {
  const ex = EXIDX[id]
  if (kind !== 'external' || ex?.mediaFrom !== smithLegPress || !isCustomEx(ex)) return id
  const source = builtinById(smithLegPress)
  return source && ex.eq === source.eq && ex.mk === source.mk && ex.bp === source.bp &&
    canonicalMuscle(ex.tg) === canonicalMuscle(source.tg) ? source.id : id
}

export function forecast(S: State, e: Entry, ordinal: number, w: number | null, side?: Side) {
  if (!validLoad(w)) return null
  const kind = forecastResistance(e)
  const prior = priorWork(S, e, cutoff(S))
  const facts = recent(S, kind, prior, ordinal, side)
  if (unweighted(kind) && w === 0) {
    const reps = median(facts.filter(a => a.w === 0).map(a => a.r))
    return reps == null ? null : Math.round(reps)
  }
  const load = effectiveLoad(kind, w, massAt(S))
  if (!load || load <= 0) return null
  const id = forecastCurveId(exerciseKey(S, e.id), kind)
  // Decimal assistance and curve interpolation can both lose precision at a boundary.
  const epsilon = 1e-12
  const capacities = facts.flatMap(a => {
    if (!a.load || a.load <= 0) return []
    if (Math.abs(a.load - load) <= epsilon) return [a.r + 2]
    const old = fractionAt(id, a.r + 2)
    if (!old) return []
    // A conversion exactly on a knot can land just outside the curve.
    const p = old * load / a.load
    const bounded = Math.min(1, Math.max(0.15, p))
    const c = Math.abs(p - bounded) <= epsilon ? capacityAt(id, bounded) : null
    return c == null ? [] : [c]
  })
  const estimate = Math.round((median(capacities) ?? 0) - 2 + epsilon)
  return estimate > 0 ? estimate : null
}

export function initialLoad(S: State, e: Entry, prior: Prior, midpoint: number, inputs?: Observation[]) {
  const id = exerciseKey(S, e.id)
  const p = fractionAt(id, midpoint + 2)
  if (!p) return null
  const estimate = median(recent(S, meaningOf(e), prior, 0).flatMap(a => {
    const old = fractionAt(id, a.r + 2)
    if (!old || !a.load || a.load <= 0) return []
    inputs?.push(observation(a.row!, 1, a.w, a.r, a.d))
    return [a.load * p / old]
  }))
  return estimate == null ? null : enteredLoad(meaningOf(e), estimate, massAt(S))
}
