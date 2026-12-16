import type { Entry, SetRow, Workout } from '../types/model.ts'
import { isPerSide, modeOf, repStep } from './history/modes.ts'
import { setSpanAt } from './history/row-edit.ts'
import { DUP_DAYS } from './progression.ts'
import { ordinary, originalBounds, PLAN_MAX_REPS, repBounds, shapeOf } from './work-evidence.ts'
import { isSideSet, isWarmupRow } from './workout-model.ts'

type Flow = {
  seconds: number
  switching?: boolean
  unitDone?: boolean
  unit: number[]
  step?: { roundDone: boolean } | null
}

// The row stays with its round through Undo, edits and moving warm-up rungs.
// A boundary consumes a round even if no timer will run.
export function recordRound(entries: Entry[], head: SetRow, flow: Flow) {
  if (!flow.step || head.restRound != null || head.rechecked) return
  let closed = 0
  for (const idx of flow.unit) {
    const { sets, swappedThroughRound } = entries[idx]!
    if (Number.isSafeInteger(swappedThroughRound)) closed = Math.max(closed, swappedThroughRound!)
    for (const row of sets) {
      if (row.closesRound && Number.isSafeInteger(row.restRound)) closed = Math.max(closed, row.restRound!)
    }
  }
  head.restRound = closed + 1
  if (flow.step.roundDone || flow.unitDone) head.closesRound = true
}

function lowerBound(e: Entry, row: SetRow) {
  const target = e.target
  const step = repStep(target)
  const exact = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= PLAN_MAX_REPS && !(n % step) ? n / step : null
  // A swap keeps the schedule marker for Finish, but replaces the prescribed rows.
  if (e.sessionTarget && !e.swapFrom) return exact(row.prescribedReps)
  if (Array.isArray(target?.rowReps)) return exact(target.rowReps[e.sets.filter(ordinary).indexOf(row)])
  const bounds = e.planned ? originalBounds(e) : repBounds(shapeOf(e))
  if (!bounds) return null
  // The ladder and a stamped undulating day prescribe one count even when
  // the routine retains a range. A weekly deload replaces the ladder plan.
  const policy = e.planned?.policy
  if (policy === 'ladder' && !e.deload) return exact(target?.reps)
  if (policy === 'undulating' && target?.dup != null) {
    return typeof target.dup === 'number' && DUP_DAYS[target.dup] ? exact(target.reps) : null
  }
  if (bounds[0] === bounds[1] && policy !== 'adp' && target?.reps != null) return exact(target.reps)
  // At the assistance floor ADP prescribes an earned rep goal. Elsewhere
  // today's ADP reps are only a hint within the original range.
  if (policy === 'adp' && !e.deload && row.floor != null && row.floor === target?.weight) return exact(target.reps)
  return bounds[0]
}

function missed(e: Entry, row: SetRow) {
  if (!row.done || !ordinary(row) || modeOf(shapeOf(e)) !== 'reps' || isSideSet(row) !== isPerSide(e.target)) return false
  const min = lowerBound(e, row)
  if (!min || !e.sets.some(r => !r.done && ordinary(r))) return false
  const parts = isSideSet(row) ? [row.sides.L, row.sides.R] : [row]
  return parts.every(p => p.done && Number.isInteger(p.r) && p.r! > 0) && parts.some(p => p.r! < min)
}

/** Called only where native flow already decided to start a rest. */
export function adaptiveRestSeconds(active: Workout, idx: number, i: number, flow: Flow) {
  const { seconds, step, unit } = flow
  if (!(seconds > 0) || flow.switching || flow.unitDone || (step && !step.roundDone)) return seconds
  const e = active.entries[idx]!
  const row = e.sets[i]!
  if (!row.done || isWarmupRow(row)) return seconds
  if (!step) return missed(e, row) ? seconds + 30 : seconds
  const head = e.sets[setSpanAt(e.sets, i)[0]]!
  if (!Number.isSafeInteger(head.restRound) || !(head.restRound! > 0)) return seconds
  // A now-spent partner may have closed this round before the recheck.
  let closures = 0
  let extend = false
  for (const j of unit) {
    const member = active.entries[j]!
    for (const r of member.sets) {
      if (r.restRound !== head.restRound) continue
      if (r.closesRound === true) closures++
      if (missed(member, r)) extend = true
    }
  }
  return closures === 1 && extend ? seconds + 30 : seconds
}
