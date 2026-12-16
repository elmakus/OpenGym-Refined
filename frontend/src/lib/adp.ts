// The ADP policy for nextPrescription. Live adjustment and replay both read the
// performed rows so that a correction or Undo can withdraw a previous increase.
import type { Entry, SetRow, State, Workout } from '../types/model.ts'
import type { ExerciseCfg, Prescription } from '../types/training.ts'
import { actual, allRequired, canProgress, compatible, helps, indexedWork, massAt, meaningOf, ordinary, originalBounds, priorWork, resistanceOf, shapeOf, validLoad, workFact } from './work-evidence.ts'
import { effectiveLoad, enteredLoad, initialLoad } from './nuzzo.ts'
import { loadChoices, roundToStep } from './plates.ts'
import { repStep } from './history/modes.ts'
import { hasCompletedWork, isSideSet, syncSideAggregate } from './workout-model.ts'
import { withMeaning } from './dumbbells.ts'

// A computed kg midpoint can land just below the tie (81.25 × 0.7 → 56.87499999999999).
const recommendation = (S: State, w: number) => S.unit === 'lb' ? w : roundToStep(w + 1e-11, 0.01)

export function adpResults(S: State, e: Entry, workout: Workout, loads = loadChoices(S, shapeOf(e))) {
  const bounds = originalBounds(e)
  if (!bounds || !canProgress(workout, e) || e.planned?.policy !== 'adp') return null
  const [min, max] = bounds
  const rows = workout === S.active && !workout.editingWorkoutId ? e.sets.filter(ordinary) : indexedWork(e.sets)
  const mass = massAt(S, workout), kind = meaningOf(e)
  const anchor = workFact(e, rows[0], mass)
  if (!anchor) return null
  const sign = helps(kind) ? -1 : 1
  let live: number | null = null, next: number | null = null
  const harder = (a: number | null, b: number | null) => a == null || (b != null && sign * (b - a) > 0) ? b : a
  for (const [i, row] of rows.entries()) {
    const a = workFact(e, row, mass)
    if (!a || (i && a.r < min)) continue
    const { w, r } = a
    const hold = loads.suggested(w)
    const correction = (deviation: number) => {
      const direction = sign * Math.sign(deviation)
      const load = effectiveLoad(kind, w, mass)
      if (load == null) return loads.step(w, direction) ?? hold
      const raw = load * (1 + Math.max(-0.30, Math.min(0.30, 0.04 * deviation)))
      return loads.nearest(recommendation(S, enteredLoad(kind, raw, mass)!), w, direction) ?? hold
    }
    const candidate = r < min ? correction(r - min) : r > max ? correction(r - max) : hold
    live = harder(live, candidate)
    next = harder(next, r === max ? correction(1) : candidate)
  }
  return { anchor, live, next, hint: Math.max(min, Math.min(anchor.r, max)) }
}

export function refreshAdp(S: State, e: Entry, loads?: ReturnType<typeof loadChoices>) {
  const active = S.active
  if (!active || active.editingWorkoutId || e.planned?.policy !== 'adp' || !canProgress(active, e)) return
  if (active.massPrompt === 'pending' && ['weighted', 'assisted'].includes(meaningOf(e))) return
  loads ??= loadChoices(S, shapeOf(e))
  const result = adpResults(S, e, active, loads)
  const first = e.sets.find(ordinary)
  const original = e.target?.weight
  const seed = first?.weightOrigin === 'manual' ? first.w : original
  const weight = result ? result.live : typeof seed === 'number' ? loads.suggested(seed) : null
  const step = repStep(e.target)
  const atFloor = weight != null && weight === loads.floor
  const hint = atFloor && original !== weight ? originalBounds(e)![0] * step
    : result && !atFloor ? result.hint * step : Number(e.target?.reps)
  for (const row of e.sets) {
    if (!ordinary(row) || hasCompletedWork(row)) continue
    const update = (part: SetRow) => {
      if (row.weightOrigin !== 'manual' && part.weightOrigin !== 'manual') part.w = weight
      if (!part.repOrigin && hint > 0) part.r = hint / step
    }
    if (isSideSet(row)) {
      update(row.sides.L)
      update(row.sides.R)
      Object.assign(row, syncSideAggregate(row))
    } else update(row)
  }
}

type Prior = ReturnType<typeof priorWork>
export function adpHistory(S: State, e: Entry) {
  const before = S.active?.exposureStart ?? S.active?.start ?? Date.now()
  return priorWork(S, e, before).filter(({ entry, workout, mass }) =>
    canProgress(workout, entry) && workFact(entry, indexedWork(entry.sets)[0], mass))
}

// Replay only exposures since entry into this floor. An earned extra set is
// relative to the routine's own base count, which can differ on another day.
function floorPlan(prior: Prior, floor: number, bounds: [number, number], cfg: ExerciseCfg, cap: number): Partial<Prescription> {
  const [min, max] = bounds
  let goal = min, extra = 0, capped = false
  const count = (base: number) => Math.max(base, Math.min(cap, base + extra))
  for (const { entry, mass } of prior.slice().reverse()) {
    const first = indexedWork(entry.sets)[0]
    const a = actual(first)!
    const atFloor = a.w === floor && first?.floor === floor
    const opening = entry.target?.weight
    // A manual return from a higher opening pin earns against the reset goal.
    if (!atFloor || (validLoad(opening) && opening > floor)) {
      goal = min; extra = 0; capped = false
    }
    if (!atFloor) continue
    const sets = Math.max(count(entry.planned?.sets || 1), Number(entry.target?.sets) || 1)
    if (!allRequired(entry, sets, goal, mass)) continue
    if (goal < max) goal++
    else if (sets < cap) { extra++; goal = min; capped = false }
    else capped = true
  }
  const reps = goal * repStep(cfg), sets = count(cfg.sets || 1)
  return capped && sets >= cap ? { sets, reps, harderVariation: true, why: ['{0} sets of {1}. Time to add weight or try a harder variation.', sets, reps] } : { sets, reps }
}

export function adpPrescription(S: State, cfg: ExerciseCfg, first: boolean, cap: number, loads = loadChoices(S, cfg)): Prescription {
  const e: Entry = {
    id: cfg.id!, sets: [], target: withMeaning(S, cfg),
    planned: { ...cfg, first, policy: 'adp', resistance: resistanceOf(cfg) },
  }
  const bounds = originalBounds(e)
  const prior = adpHistory(S, e)
  const history = prior.filter(p => compatible(p.entry, e))
  const earned = history[0]
  const result = earned && adpResults(S, earned.entry, earned.workout, loads)
  let weight = result?.next
  if (!result) {
    if (cfg.weight && loads.valid(cfg.weight)) weight = cfg.weight
    else if (prior.length && bounds) {
      const estimate = initialLoad(S, e, prior, (bounds[0] + bounds[1]) / 2)
      if (estimate != null) {
        const target = recommendation(S, estimate)
        if (!loads.list || loads.conservative(target) != null) weight = loads.nearest(target)
      }
      if (weight == null) weight = loads.conservative(actual(indexedWork(prior[0]!.entry.sets)[0])!.w)
    }
  }
  const harder = result && weight != null && (weight - result.anchor.w) * (helps(meaningOf(e)) ? -1 : 1) > 0
  return {
    policy: 'adp', kind: !result ? 'first' : harder ? 'up' : 'hold',
    ...(weight == null ? {} : { weight }),
    reps: result ? result.hint * repStep(cfg) : cfg.reps,
    ...(bounds && weight != null && weight === loads.floor ? floorPlan(history, weight, bounds, cfg, cap) : {}),
  }
}
