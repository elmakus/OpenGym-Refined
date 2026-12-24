// The ADP policy for nextPrescription. Live adjustment and replay both read the
// performed rows so that a correction or Undo can withdraw a previous increase.
import type { LastEntry } from '../types/history.ts'
import { entryRoutineId } from './history/lookups.ts'
import type { Entry, SetRow, State, Workout } from '../types/model.ts'
import type { CaptureLoad, ExerciseCfg, LoadChoice, LoadReason, Observation, Prescription, Why } from '../types/training.ts'
import { actual, allRequired, canProgress, compatible, enteringGroupStage, helps, indexedWork, massAt, meaningOf, observation, ordinary, originalBounds, priorWork, resistanceOf, shapeOf, validLoad, workFact } from './work-evidence.ts'
import { effectiveLoad, enteredLoad, initialLoad } from './nuzzo.ts'
import { loadChoices } from './plates.ts'
import { isPerSide, repStep } from './history/modes.ts'
import { hasCompletedWork, isSideSet, syncSideAggregate } from './workout-model.ts'
import { roundRecommendation, withMeaning } from './dumbbells.ts'

type Decisions = { live?: LoadReason; next?: LoadReason }

export function adpResults(S: State, e: Entry, workout: Workout, loads = loadChoices(S, shapeOf(e)), decisions?: Decisions) {
  const bounds = originalBounds(e)
  if (!bounds || !canProgress(workout, e) || e.planned?.policy !== 'adp') return null
  const [min, max] = bounds
  const rows = workout === S.active && !workout.editingWorkoutId ? e.sets.filter(ordinary) : indexedWork(e.sets)
  const mass = massAt(S, workout), kind = meaningOf(e)
  // For explanation only. Read the current exposure's frozen fields, never its weight log.
  const sessionMass = decisions && kind !== 'external' && S.active && workout !== S.active ? massAt({}, S.active) : null
  const holdMass = decisions && kind === 'assisted' && workout !== S.active ? massAt({}, workout) : null
  const anchor = workFact(e, rows[0], mass)
  if (!anchor) return null
  const sign = helps(kind) ? -1 : 1
  let live: number | null = null, next: number | null = null
  const harder = (a: number | null, b: number | null) => a == null || (b != null && sign * (b - a) > 0)
  for (const [i, row] of rows.entries()) {
    const a = workFact(e, row, mass)
    if (!a || (i && a.r < min)) continue
    const { w, r } = a
    const kept: LoadChoice = {}
    const hold = loads.suggested(w, kept)
    const choose = (selected: number | null, pick: LoadChoice, facts: { change?: number; capped?: true; massMissing?: true; mass?: number; rawEntered?: number; sessionMass?: number } = {}) => ({
      selected,
      reason: decisions ? {
        kind: 'adp' as const, source: observation(row!, i + 1, w, r, workout === S.active ? undefined : workout.d ?? ''),
        min, max, selected, ...pick,
        ...(holdMass != null ? { mass: holdMass } : {}), ...(sessionMass != null && kind === 'assisted' ? { sessionMass } : {}), ...facts,
      } : undefined,
    })
    const correction = (deviation: number) => {
      const direction = sign * Math.sign(deviation)
      const load = effectiveLoad(kind, w, mass)
      const pick: LoadChoice = {}
      if (load == null) {
        const step = loads.step(w, direction, pick)
        const missing = mass == null && (kind === 'assisted' || kind === 'weighted' || kind === 'body')
        return step == null ? choose(hold, kept) : choose(step, pick, missing ? { massMissing: true } : {})
      }
      const requested = 0.04 * deviation
      const change = Math.max(-0.30, Math.min(0.30, requested))
      const raw = load * (1 + change)
      const entered = enteredLoad(kind, raw, mass)!
      const selected = loads.nearest(roundRecommendation(entered, S.unit), w, direction, pick)
      return selected == null ? choose(hold, kept) : choose(selected, pick, {
        change, ...(requested !== change ? { capped: true } : {}),
        ...(decisions && kind !== 'external' && mass != null ? { mass, rawEntered: entered, ...(sessionMass != null ? { sessionMass } : {}) } : {}),
      })
    }
    const candidate = r < min ? correction(r - min) : r > max ? correction(r - max) : choose(hold, kept)
    const earned = r === max ? correction(1) : candidate
    if (harder(live, candidate.selected)) {
      live = candidate.selected
      if (decisions) decisions.live = candidate.reason
    }
    if (harder(next, earned.selected)) {
      next = earned.selected
      if (decisions) decisions.next = earned.reason
    }
  }
  return { anchor, live, next, hint: Math.max(min, Math.min(anchor.r, max)) }
}

export function refreshAdp(S: State, e: Entry, loads?: ReturnType<typeof loadChoices>) {
  const active = S.active
  if (!active || active.editingWorkoutId || e.planned?.policy !== 'adp' || !canProgress(active, e)) return
  if (active.massPrompt === 'pending' && ['weighted', 'assisted'].includes(meaningOf(e))) return
  loads ??= loadChoices(S, shapeOf(e))
  const decisions: Decisions = {}
  const result = adpResults(S, e, active, loads, decisions)
  const first = e.sets.find(ordinary)
  const original = e.target?.weight
  const seed = first?.weightOrigin === 'manual' ? first.w : original
  const pick: LoadChoice = {}
  const weight = result ? result.live : typeof seed === 'number' ? loads.suggested(seed, pick) : null
  const opening = e.openingReason
  const assistanceReselected = e.loadBasis === 'assistance' && pick.choice
  // An opening load that needed no snap is its own target.
  const openingTarget = opening?.target ?? (opening?.choice == null ? opening?.selected : undefined)
  const reason = result ? decisions.live : first?.weightOrigin === 'manual'
    ? { kind: 'inherit' as const, set: 1, selected: weight, ...pick }
    : assistanceReselected && pick.target !== openingTarget ? { kind: 'session' as const, selected: weight, ...pick }
    : opening && { ...opening, selected: weight, ...pick,
      ...(opening.tie != null && e.loadBasis === 'assistance' && (assistanceReselected || !loads.valid(opening.tie)) ? { tie: pick.tie } : {}) }
  const step = repStep(e.target)
  const atFloor = weight != null && weight === loads.floor
  const hint = atFloor && (original !== weight || (result && result.anchor.w !== weight)) ? originalBounds(e)![0] * step
    : result && !atFloor ? result.hint * step : Number(e.target?.reps)
  for (const row of e.sets) {
    if (!ordinary(row) || hasCompletedWork(row)) continue
    if (row.weightOrigin !== 'manual') {
      if (reason) row.loadReason = reason
      else delete row.loadReason
    }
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

/** Factual work from the same prior exposure as ADP, already in today's load meaning. */
export function compatibleLast(S: State, e: Entry): LastEntry | null {
  if (e.planned?.policy !== 'adp') return null
  const prior = adpHistory(S, e).find(p => compatible(p.entry, e))
  if (!prior) return null
  const { entry, workout, mass } = prior
  // The anchor is an equal-load pair. Later completed sides keep their own actuals.
  const sets = entry.sets.filter(row => isSideSet(row)
    ? workFact(entry, row, mass, 'L') && workFact(entry, row, mass, 'R')
    : workFact(entry, row, mass))
  const rid = entryRoutineId(workout, entry)
  return { d: workout.d, sets, target: entry.target ?? null, ...(entry.planned ? { planned: entry.planned } : {}), ...(rid ? { rid } : {}) }
}

export function floorCapHint(sets: number, goal: number, cfg?: ExerciseCfg | null): Why {
  return isPerSide(cfg)
    ? ['{0} sets of {1} per side. Time to add weight or try a harder variation.', sets, goal]
    : ['{0} sets of {1}. Time to add weight or try a harder variation.', sets, goal]
}

// Replay only exposures since entry into this floor. An earned extra set is
// relative to the routine's own base count, which can differ on another day.
function floorPlan(prior: Prior, floor: number, bounds: [number, number], cfg: ExerciseCfg, cap: number) {
  const [min, max] = bounds
  let goal = min, extra = 0, capped = false
  let check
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
    const met = allRequired(entry, sets, goal, mass)
    if (entry === prior[0]?.entry) check = { sets, goal, met }
    if (!met) continue
    if (goal < max) goal++
    else if (enteringGroupStage(cfg, entry.group)) { goal = min; extra = 0; capped = false }
    else if (sets < cap) { extra++; goal = min; capped = false }
    else capped = true
  }
  const reps = goal * repStep(cfg), sets = count(cfg.sets || 1)
  const plan: Partial<Prescription> = capped && sets >= cap ? { sets, reps, harderVariation: true, why: floorCapHint(sets, goal, cfg) } : { sets, reps }
  return { plan, check }
}

export function adpPrescription(S: State, cfg: ExerciseCfg, first: boolean, cap: number, loads = loadChoices(S, cfg), capture?: CaptureLoad): Prescription {
  const e: Entry = {
    id: cfg.id!, sets: [], target: withMeaning(S, cfg),
    planned: { ...cfg, first, policy: 'adp', resistance: resistanceOf(cfg) },
  }
  const bounds = originalBounds(e)
  const prior = adpHistory(S, e)
  const history = prior.filter(p => compatible(p.entry, e))
  const earned = history[0]
  const decisions: Decisions = {}
  const result = earned && adpResults(S, earned.entry, earned.workout, loads, capture && decisions)
  let weight = result?.next
  let reason = decisions.next
  if (!result) {
    if (cfg.weight && loads.valid(cfg.weight)) {
      weight = cfg.weight
      reason = { kind: 'plan', selected: weight }
    } else if (prior.length && bounds) {
      const inputs: Observation[] = []
      const midpoint = (bounds[0] + bounds[1]) / 2
      const estimate = initialLoad(S, e, prior, midpoint, capture && inputs)
      if (estimate != null) {
        const target = roundRecommendation(estimate, S.unit)
        if (!loads.list || loads.conservative(target) != null) {
          const pick: LoadChoice = {}
          weight = loads.nearest(target, undefined, 0, pick)
          reason = { kind: 'estimate', inputs, midpoint, estimate, selected: weight, ...pick }
        }
      }
      if (weight == null) {
        const latest = prior[0]!
        const row = indexedWork(latest.entry.sets)[0]!
        const { w, r } = actual(row)!
        const pick: LoadChoice = {}
        weight = loads.conservative(w, pick)
        const massMissing = inputs.length && estimate == null && massAt(S) == null
        reason = { kind: 'fallback', set: 1, w, r, d: latest.workout.d, selected: weight, ...pick,
          ...(massMissing ? { massMissing: true } : {}) }
      }
    }
  }
  const floor = bounds && weight != null && weight === loads.floor ? floorPlan(history, weight, bounds, cfg, cap) : null
  if (capture) {
    if (reason?.kind === 'adp' && floor) reason = { ...reason, floorGoal: floor.plan.reps! / repStep(cfg),
      floorSets: floor.plan.sets, floorCheck: floor.check, harderVariation: floor.plan.harderVariation }
    capture(reason ?? { kind: 'missing', cause: cfg.weight || loads.list?.length === 0 ? 'equipment' : 'history', selected: null })
  }
  const harder = result && weight != null && (weight - result.anchor.w) * (helps(meaningOf(e)) ? -1 : 1) > 0
  return {
    policy: 'adp', kind: !result ? 'first' : harder ? 'up' : 'hold',
    ...(weight == null ? {} : { weight }),
    reps: result ? result.hint * repStep(cfg) : cfg.reps,
    ...floor?.plan,
  }
}
