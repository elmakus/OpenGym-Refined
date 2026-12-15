// A read-only comparison of two disjoint samples. Nothing here feeds a
// prescription or the native strength and record statistics.
import type { Entry, State, Workout } from '../types/model.ts'
import { comparable, eligible, exerciseKey, massAt, meaningOf, workFact } from './work-evidence.ts'
import { effectiveLoad, fractionAt, median } from './nuzzo.ts'
import { entryAs } from './dumbbells.ts'
import { EXIDX } from './exercises.ts'
import { isoOf } from './format.ts'
import { workoutAt, workoutDay } from './history.ts'
import { primaryMuscle } from './muscles.ts'
import { isSideSet } from './workout-model.ts'

export function trendFrom(today: string, months: number) {
  if (!months) return ''
  const day = new Date(today + 'T12:00:00')
  const last = new Date(day.getFullYear(), day.getMonth() - months + 1, 0, 12)
  last.setDate(Math.min(day.getDate(), last.getDate()))
  return isoOf(last)
}

// Dividing two indices can put an exact 2% change a few floating-point steps below the boundary.
const threshold = 2 - 1e-12
export const trendDirection = (change: number) => change >= threshold ? 'rising' : change <= -threshold ? 'falling' : 'stable'

type Sample = { d: string; w: Workout; e: Entry }

type Reason = 'mass' | 'resistance' | 'incomplete' | 'range' | 'shape' | 'excluded'

function firstIndex(S: State, id: string, { w, e }: Sample): number | Reason {
  const kind = meaningOf(e)
  const mass = massAt(S, w)
  if (kind !== 'external') {
    if (kind !== 'body' && kind !== 'weighted' && kind !== 'assisted') return 'resistance'
    if (mass == null) return 'mass'
  }
  let reason: Reason = 'incomplete'
  for (const row of entryAs(e, 'each').sets) {
    const a = workFact(e, row, mass)
    if (!a) continue
    const load = effectiveLoad(kind, a.w, mass)
    if (!load || !Number.isFinite(load)) { reason = 'resistance'; continue }
    reason = 'range'
    const left = fractionAt(id, (isSideSet(row) ? row.sides.L.r! : a.r) + 2)
    if (!left) continue
    if (!isSideSet(row)) return load / left
    const right = fractionAt(id, row.sides.R.r! + 2)
    if (right) return (load / left + load / right) / 2
  }
  return reason
}

function series(S: State, id: string, samples: Sample[]) {
  const candidates = samples.filter(({ w, e }) => eligible(w, e))
  const latest = candidates.at(-1)?.e
  const reasons = new Set<Reason>()
  const points = candidates.flatMap(sample => {
    const index = latest && comparable(sample.e, latest) ? firstIndex(S, id, sample) : 'shape'
    if (typeof index === 'string') { reasons.add(index); return [] }
    return Number.isFinite(index) ? [{ d: sample.d, index }] : []
  })
  if (candidates.length < samples.length) reasons.add('excluded')
  const n = points.length >= 6 ? 3 : 2
  const indices = points.map(p => p.index)
  const change = points.length < 4 ? null : 100 * (median(indices.slice(-n))! / median(indices.slice(0, n))! - 1)
  return { id, observed: samples.length, points, change, reasons: [...reasons] }
}

export function strengthTrends(S: State, months: number, today: string) {
  const from = trendFrom(today, months)
  const byId = new Map<string, Sample[]>()
  for (const w of [...(S.workouts || [])].sort((a, b) => workoutAt(a) - workoutAt(b))) {
    const d = workoutDay(w)
    if (!d || d < from || d > today) continue
    for (const e of w.entries || []) {
      const id = exerciseKey(S, e.id)
      const samples = byId.get(id) ?? []
      if (samples.at(-1)?.w === w) continue
      samples.push({ d, w, e })
      byId.set(id, samples)
    }
  }
  const groups = new Map<string | null, ReturnType<typeof series>[]>()
  for (const [id, samples] of byId) {
    const primary = primaryMuscle(EXIDX[id])
    const exercises = groups.get(primary) ?? []
    exercises.push(series(S, id, samples))
    groups.set(primary, exercises)
  }
  return Array.from(groups, ([muscle, exercises]) => {
    const values = exercises.flatMap(e => e.change == null ? [] : [e.change])
    const change = muscle && values.length >= 2 ? values.reduce((a, b) => a + b, 0) / values.length : null
    return { muscle, exercises, change }
  })
}
