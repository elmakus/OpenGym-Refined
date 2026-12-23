// Shared by Cards and the in-app strip. All decisions use the current workout,
// including after resume or Undo. UI drafts are never historical observations.
import type { Entry, SetRow, State } from '../types/model.ts'
import type { Side } from '../types/training.ts'
import { adpHistory, refreshAdp } from './adp.ts'
import { barFloor } from './history/build-sets.ts'
import { modeOf, repStep } from './history/modes.ts'
import { cascadeWeight, setSpanAt } from './history/row-edit.ts'
import { confirmRampSource, keepLiveWeight, liveReramp, rerampWarmups, withRungWeight } from './history/warmups.ts'
import { forecast } from './nuzzo.ts'
import { exView, shownWeight, viewTarget } from './ex-unit.js'
import { loadChoices, loadKindFor } from './plates.ts'
import { warmupModeOf, warmupSource, withWarmupBlock } from './warmup-ramp.js'
import { isRungRow } from './warmup-snap.js'
import { actual, canProgress, compatible, helps, indexedWork, massAt, meaningOf, ordinary, shapeOf, unweighted, validLoad, workFact } from './work-evidence.ts'
import { hasCompletedWork, isSideSet, isWarmupRow, markWarmupEdited, setSideField, syncSideAggregate, toggleSide, WEIGHT_ORIGIN_MANUAL } from './workout-model.ts'

export function mayLog(e: Entry, i: number, side?: Side) {
  const row = e?.sets?.[i]
  if (!row) return false
  if (!ordinary(row) || (side ? row.sides?.[side]?.done : row.done)) return true
  const [first] = setSpanAt(e.sets, i)
  return !e.sets.slice(0, first).some(r => ordinary(r) && !r.done)
}

export function weightLocked(e: Entry, i: number) {
  const [at, count] = setSpanAt(e.sets, i)
  return (count === 2 || isSideSet(e.sets[i])) && e.sets.slice(at, at + count).some(hasCompletedWork)
}

export function hideSuggestions(S: State, e: Entry) {
  return S.hideSuggestedReps === true && !!S.active && !S.active.editingWorkoutId && !S.active.backfill &&
    !e.deload && modeOf(shapeOf(e)) === 'reps'
}

// A typed or copied actual is visible without revealing the exercise's targets.
export function hiddenRepPlan(S: State, e: Entry) {
  return hideSuggestions(S, e) && e.sets.some(row => ordinary(row) &&
    (isSideSet(row) ? [row.sides.L, row.sides.R] : [row]).some(part => part.repOrigin !== 'revealed'))
}

export function hiddenReps(S: State, e: Entry, row: SetRow, part = row): boolean {
  if (part === row && isSideSet(row)) return hiddenReps(S, e, row, row.sides.L) || hiddenReps(S, e, row, row.sides.R)
  return !part.done && !part.repOrigin && hideSuggestions(S, e) && ordinary(row)
}

/** The set label may show one limb, never a total that gives away the other. */
export function visibleSet(S: State, e: Entry, row: SetRow): SetRow | null {
  if (!isSideSet(row)) return hiddenReps(S, e, row) ? null : row
  const { L, R } = row.sides
  const hideL = hiddenReps(S, e, row, L), hideR = hiddenReps(S, e, row, R)
  if (!hideL && !hideR) return row
  if (hideL && hideR) return null
  return { ...row, r: undefined, sides: { L: hideL ? { ...L, r: undefined } : L, R: hideR ? { ...R, r: undefined } : R } }
}

// Match entered loads (including assistance pins). Mass still governs legality and ADP.
export function plateauReps(S: State, e: Entry, loads = loadChoices(S, shapeOf(e))) {
  const goals = new Map<SetRow, number>()
  if (!hideSuggestions(S, e) || !canProgress(S.active!, e) || e.planned?.policy !== 'adp') return goals
  const work = e.sets.filter(ordinary)
  const first = work[0]
  const anchor = isSideSet(first) ? first.sides.L.w : first?.w
  if (!loads.valid(anchor) || (isSideSet(first) && first.sides.R.w !== anchor)) return goals
  let matches = 0
  for (const { entry, mass } of adpHistory(S, e)) {
    if (!compatible(entry, e)) continue
    const rows = indexedWork(entry.sets)
    if (workFact(entry, rows[0], mass)?.w !== anchor) break
    matches++
    for (const [i, row] of work.entries()) {
      for (const side of isSideSet(row) ? ['L', 'R'] as const : [undefined]) {
        const part = side ? row.sides![side]! : row
        if (part.w !== anchor || !hiddenReps(S, e, row, part)) continue
        const fact = workFact(entry, rows[i], mass, side)
        if (fact?.w === anchor) goals.set(part, Math.max(goals.get(part) ?? 0, fact.r + 1))
      }
    }
  }
  if (matches < 2) goals.clear()
  return goals
}

export function repStepValue(S: State, e: Entry, i: number, direction: number, side?: Side, goal?: number): [number, 'revealed' | 'manual'] {
  const row = e.sets[i]!, part = side ? row.sides![side]! : row
  if (goal == null && hiddenReps(S, e, row, part)) {
    const ordinal = e.sets.filter(ordinary).indexOf(row)
    const estimate = ordinal >= 0 ? forecast(S, e, ordinal, part.w ?? null, side) : null
    return [estimate ?? part.r ?? 0, 'revealed']
  }
  return [Math.max(0, (goal ?? (part.r || 0)) + direction * (side ? 1 : repStep(e.target))), 'manual']
}

type CheckResult = { error?: 'order' | 'reps' | 'load' | 'missing' | 'assistance' | 'duration'; copy?: number; goal?: number }

export function keepHeld(row: SetRow, seconds: number, plan: number) {
  row.sec = seconds
  row.held = true
  if (!row.done) row.planSec ??= plan
}

export function completion(S: State, e: Entry, i: number, side?: Side, playing?: 'play' | 'auto' | 'preview', goal?: number): CheckResult {
  const row = e?.sets?.[i]
  const part = side ? row?.sides?.[side] : row
  if ((S.active?.massPrompt === 'pending' && playing !== 'preview') || !row || !part || isSideSet(row) !== !!side) return { error: 'order' }
  if (part.done) return {}
  const past = S.active?.editingWorkoutId || S.active?.backfill
  if (!past && !mayLog(e, i, side)) return { error: 'order' }
  const cfg = shapeOf(e), mode = modeOf(cfg)
  if (mode === 'time' && !playing && !(Number.isFinite(row.sec) && row.sec! > 0)) return { error: 'duration' }
  if (!past && (mode === 'reps' || (mode === 'time' && part.w != null))) {
    const error = loadChoices(exView(S, e.id), viewTarget(S, e.id, cfg)).error(shownWeight(S, e.id, part.w))
    if (error) return { error }
  }
  if (mode !== 'reps') return {}
  const hidden = hiddenReps(S, e, row, part)
  if (hidden && goal == null) {
    const source = actual(e.sets[i - 1], side)
    return source ? { copy: source.r } : { error: 'reps' }
  }
  const reps = hidden ? goal : part.r
  if (!Number.isInteger(reps) || reps! <= 0) return { error: 'reps' }
  return hidden ? { goal } : {}
}

export function toggleLogged(S: State, e: Entry, i: number, side?: Side, shown?: number) {
  const { copy, goal, error } = completion(S, e, i, side, undefined, shown)
  if (error) return false
  const row = e.sets[i]!
  const part = side ? row.sides![side]! : row
  const reps = goal ?? copy
  if (reps != null) {
    part.repOrigin = 'copied'
    part.repSeed = part.r
    part.r = reps
  } else if (part.done && part.repOrigin === 'copied') {
    part.r = part.repSeed
    delete part.repOrigin
    delete part.repSeed
  }
  if (side) e.sets[i] = toggleSide(row, side)
  else row.done = !row.done
  const active = S.active!
  if (active.editingWorkoutId) return true
  const logged = e.sets[i]!, kind = meaningOf(e)
  if (!active.backfill && !side && !logged.done && !isWarmupRow(logged) && Number(e.target?.backoffStep) > 0 && Array.isArray(e.target?.rowWeights)) {
    const k = e.sets.slice(0, i).filter(r => !isWarmupRow(r)).length
    const weights = e.target.rowWeights
    if (weights[k] > 0) e.target.rowWeights = weights.map((w, j) => j === k ? 0 : w)
  }
  if (isWarmupRow(logged)) confirmRampSource(logged, e.sets[i + 1])
  if (ordinary(logged) && helps(kind)) {
    if (hasCompletedWork(logged)) logged.floor ??= loadChoices(S, shapeOf(e)).floor
    else delete logged.floor
  }
  if ((kind === 'assisted' || kind === 'weighted') && e.planned?.policy === 'adp' && !active.massPrompt && !active.backfill &&
      canProgress(active, e) && i === e.sets.findIndex(ordinary) && actual(logged) && !massAt(S, active)) active.massPrompt = 'pending'
  const reopen = kind === 'assisted' && isWarmupRow(logged) && !active.backfill &&
    modeOf(e.target) === 'reps' && !keepLiveWeight(true)(logged)
  const loads = reopen ? loadChoices(S, shapeOf(e)) : undefined
  refreshAdp(S, e, loads)
  if (loads?.list) {
    const work = e.sets.find(ordinary)?.w
    if (work == null) {
      // A mass answer can invalidate a logged pin after the working load was cleared.
      if (!loads.valid(logged.w)) e.sets[i] = { ...withRungWeight(logged, null), loadReason: { kind: 'missing', cause: 'work', selected: null } }
    } else {
      const ramp = loads.conservative(work) == null ? null : loads.ramp
      // Count warm-ups depend on the preceding pin. Percentage rungs are independent.
      const keep = keepLiveWeight(true)
      e.sets = rerampWarmups(e.sets, ramp, 0, true, (row, j) =>
        j < i || (j > i && (isRungRow(logged) || isRungRow(row) || keep(row))))
    }
  }
  return true
}

// Mutate a store draft in the exercise's displayed unit.
export function changeSet(S: State, e: Entry, i: number, field: string, v: number | null, side?: Side, origin: 'manual' | 'revealed' = 'manual', loads?: ReturnType<typeof loadChoices>) {
  const past = S.active?.editingWorkoutId || S.active?.backfill
  const row = e?.sets?.[i]
  const part = side ? row?.sides?.[side] : row
  if (S.active?.massPrompt === 'pending' || !row || !part || (!past && !mayLog(e, i, side))) return false
  if ((field === 'r' || field === 'sec') && part.done && !(Number.isFinite(v) && v! > 0)) return false
  if (field === 'w') {
    if (v != null && !validLoad(v)) return false
    const cfg = shapeOf(e)
    loads ??= loadChoices(S, cfg)
    if (v == null && (unweighted(meaningOf(e)) || (modeOf(cfg) === 'time' && loads.valid(0)))) v = 0
    if (!past && (weightLocked(e, i) || (v == null ? part.done : !loads.valid(v)))) return false
    const prev = part.w
    const [start, count] = setSpanAt(e.sets, i)
    const assign = (r: SetRow) => { r.w = v; r.weightOrigin = WEIGHT_ORIGIN_MANUAL }
    if (past) {
      assign(part)
      if (side) e.sets[i] = syncSideAggregate(row)
    } else {
      for (let j = start; j < start + count; j++) {
        const r = e.sets[j]!
        assign(r)
        if (isSideSet(r)) {
          assign(r.sides.L)
          assign(r.sides.R)
        }
        e.sets[j] = markWarmupEdited(r, field)
      }
    }
    const backoffStep = Number(e.target?.backoffStep) || 0
    e.sets = cascadeWeight(e.sets, past ? i : start + count - 1, v, past ? side : null, backoffStep,
      { prev, live: !past, exact: !past && backoffStep > 0 && loadKindFor(S, cfg) === 'balanced' })
    if (!past && isWarmupRow(row)) confirmRampSource(e.sets[i], e.sets[i + 1])
    if (!past && !isWarmupRow(row) && i === e.sets.findIndex(x => !isWarmupRow(x)) && modeOf(cfg) === 'reps') {
      const floor = barFloor(S, e.id)
      const assisted = helps(meaningOf(e))
      // Own rungs can round together or reach the work load, then split on a later edit.
      // Carried blocks have no rung markers and retain yesterday's manual warm-ups.
      const generated = i === 0 || warmupModeOf(cfg) != null || e.sets.slice(0, i).some(isRungRow)
      if (v != null && ((i === 0 && prev == null) || (!assisted && generated && warmupSource(S, cfg).kind === 'own'))) {
        e.sets = withWarmupBlock(S, cfg, e.sets, { grid: loads.ramp, floor, unit: S.unit })
      } else e.sets = liveReramp(e.sets, loads.ramp, floor, assisted)
    }
  } else {
    if (field === 'r') {
      part.repOrigin = origin
      delete part.repSeed
    }
    if (side) e.sets[i] = setSideField(row, side, field, v)
    else if (v == null) delete row[field]
    else row[field] = v
    if (field === 'sec') delete row.planSec
    e.sets[i] = markWarmupEdited(e.sets[i]!, field)
  }
  if (!past && ordinary(row) && (field === 'w' || (field === 'r' && part.done))) refreshAdp(S, e, loads)
  return true
}
