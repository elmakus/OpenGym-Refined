// Warm-ups: the ramp a warm-up block climbs toward the work weight (on the step, the dumbbells
// owned or the gym's plates, never under the bar), re-aiming it, adding a warm-up row, and turning
// a row into a warm-up and back.
import { isWarmupRow, isDropSet, isRestPauseSet, hasCompletedWork, makeSideSet, isSideSet, syncSideAggregate } from '../workout-model.ts'
import { isAssisted } from '../exercises.ts'
import { isRungRow, rungWeight, assistanceRung, snapRung, rampWeights } from '../warmup-snap.js'
import { inclineFrom, levelFrom } from '../incline.js'
import { isPerSide } from './modes.ts'
import type { SetRow } from '../../types/model.ts'
import type { ExerciseCfg, LoadChoice, LoadReason, MaybeRow } from '../../types/training.ts'
import type { WarmupStep } from '../../types/history.ts'

// Close half the gap. More help is easier, so start at twice the working
// assistance and round up. An edited warm-up cannot force a harder next rung.
function nextRung(from: number, to: number, step: WarmupStep, floor: number, assisted: boolean, pick: LoadChoice): number {
  if (assisted) {
    const top = from > 0 ? from : 2 * to
    const midpoint = (top + to) / 2
    if (midpoint < to) pick.workLimit = true
    return assistanceRung(to === 0 ? 0 : Math.max(to, midpoint), to, step, pick)
  }
  if (!(to > 0)) return 0
  if (from >= to) {
    pick.workLimit = true
    return to
  }
  return snapRung((from + to) / 2, to, step, floor, pick)
}

export function warmupReason(row: SetRow, work: number, selected: number | null, pick: LoadChoice, assisted: boolean, from = 0): LoadReason {
  if (selected == null) return { kind: 'missing', cause: 'equipment', selected }
  if (row.wb && !assisted) return { kind: 'bar', selected }
  if (!assisted && (row.wp === 0 || !work)) return { kind: 'body', selected }
  const input = typeof row.wp === 'number' ? { pct: row.wp } : { from: assisted && !from ? work * 2 : from }
  return { kind: 'ramp', w: work, ...input, ...(assisted ? { inverse: true } : {}), selected, ...pick }
}

// The pin actually logged can change independently of the original ramp calculation.
export function confirmRampSource(prev: MaybeRow, row: MaybeRow) {
  const r = row?.loadReason
  if (!row || r?.kind !== 'ramp' || !r.inverse || hasCompletedWork(row) || row.weightOrigin === 'manual') return
  const loggedFrom = prev?.done ? prev.w ?? undefined : undefined
  if (loggedFrom !== r.loggedFrom) row.loadReason = { ...r, loggedFrom }
}

export function withRungWeight(row: SetRow, w: number | null): SetRow {
  return isSideSet(row)
    ? syncSideAggregate({ ...row, sides: { L: { ...row.sides.L, w }, R: { ...row.sides.R, w } } })
    : { ...row, w }
}

/**
 * Recompute the warm-up block so it ramps toward the weight the work rows ACTUALLY carry.
 *
 * buildSets prepends the warm-ups before a prescription is applied, and applyPrescription
 * deliberately rewrites work rows only — so without this the ramp still aims at last
 * session's weight. On a deload that put the last warm-up above every work set, which is
 * the exact opposite of what a warm-up is for.
 *
 * A warm-up already logged keeps its weight and becomes what the next one ramps from: it
 * happened, and rewriting performed work is data loss. Entries with nothing to ramp toward
 * — cardio, bodyweight, an unloaded hold — are returned untouched. `floor` is the lift's bar
 * (barFloor): no open warm-up is ramped under it.
 */
// `keep` says which rows stay as they are: a logged one always (rewriting performed work is data
// loss), and during a workout a rung you typed yourself too (liveReramp below).
export function rerampWarmups(rows: SetRow[], step: WarmupStep | null = 2.5, floor: number = 0, assisted: boolean = false, keep: (row: SetRow, index: number) => unknown = row => row.done): SetRow[] {
  const firstWork = rows.findIndex(x => !isWarmupRow(x))
  if (firstWork <= 0) return rows
  const target = rows[firstWork]!.w
  // Zero leaves the warm-up numbers alone, but an open automatic rung no longer
  // has a positive work load to explain it. Never rewrite a logged or manual choice.
  if (target === 0 && step != null && !assisted) {
    return rows.map((row, i) => i < firstWork && row.loadReason?.kind === 'ramp' && !hasCompletedWork(row) && row.weightOrigin !== 'manual'
      ? { ...row, loadReason: undefined } : row)
  }
  if (target == null || (step != null && !assisted && !(target > 0))) return rows
  const out = rows.slice()
  let from = 0
  for (let i = 0; i < firstWork; i++) {
    if (keep(out[i]!, i)) { from = out[i]!.w || 0; continue }
    // A rung of a generated or saved block (lib/warmup-ramp.js) keeps its own share of the work
    // weight instead of halving the gap: 60% stays 60% of whatever the work set now weighs.
    const pick: LoadChoice = {}
    const w = step == null ? null : isRungRow(out[i])
      ? rungWeight(out[i], target, step, floor, assisted, pick)
      : nextRung(from, target, step, floor, assisted, pick)
    const row = withRungWeight(out[i]!, w)
    if (row.loadReason || rows[firstWork]!.loadReason) row.loadReason = warmupReason(row, target, w, pick, assisted, from)
    confirmRampSource(out[i - 1], row)
    out[i] = row
    from = w ?? 0
  }
  return out
}

// A rep edit marks the whole warm-up as edited, but its automatic assistance pin
// must still follow the work load and the stack allowed by a new mass answer.
export const keepLiveWeight = (assistedStack: boolean) => (row: SetRow) => {
  if (hasCompletedWork(row) || row.weightOrigin === 'manual') return true
  const repsEdited = row.repOrigin || row.sides?.L?.repOrigin || row.sides?.R?.repOrigin
  return row.edited === true && !(assistedStack && repsEdited)
}

/**
 * The open warm-ups re-aimed at the work weight after it changed mid-workout (#156): bump the first
 * work set from 100 to 110 and the rungs you have not done yet follow it. A warm-up already
 * logged, or one you set yourself, stays exactly as it is.
 */
export const liveReramp = (rows: SetRow[], step: WarmupStep | null, floor: number = 0, assisted: boolean = false): SetRow[] =>
  rerampWarmups(rows, step, floor, assisted, keepLiveWeight(assisted && !!rampWeights(step)))

/**
 * Insert a warm-up row at the end of the warm-up block, ramping toward the working weight.
 *
 * Each added row halves what is left between the last warm-up and the first work set, so the
 * first one lands at half the working weight, a second at three quarters, and so on — and a
 * row you edited by hand is what the next one ramps from. `step` is the exercise's own loading
 * step (progression.js's defaultIncrement, passed in by the caller so this module keeps no
 * dependency on progression — that one already imports from here): a warm-up you cannot
 * actually load onto the bar is noise.
 *
 * The reference is the first WORK row, never `rows[at - 1]` alone: for the first warm-up
 * `at` is 0, and reading `rows[-1]` used to fall through to the *last* row — the heaviest
 * work set — so "add warm-up set" handed you a full-weight set to correct by hand.
 */
export function insertWarmupRow(rows: SetRow[], mode: string, target: ExerciseCfg, step: WarmupStep = 2.5, floor: number = 0): SetRow[] {
  const firstWork = rows.findIndex(x => !isWarmupRow(x))
  const at = firstWork === -1 ? rows.length : firstWork
  const prev = at > 0 ? rows[at - 1] : null            // the warm-up this one ramps from
  const work = firstWork === -1 ? null : rows[firstWork]
  const pick: LoadChoice = {}
  const rampTo = (to: number) => nextRung(prev?.w || 0, to, step, floor, isAssisted(target), pick)
  const warm = mode === 'cardio'
    ? {
      min: prev ? prev.min : (work ? work.min : (target.min || 20)),
      speed: prev ? prev.speed : (work ? work.speed : (target.speed || 8)),
      ...inclineFrom(prev || work),
      ...levelFrom(prev || work),
      done: false, phase: 'warmup', warmup: true,
    }
    : mode === 'distance'
      ? {
        m: prev ? prev.m : (work ? work.m : (target.m || 20)),
        w: rampTo(work ? (work.w || 0) : (target.weight || 0)),
        done: false, phase: 'warmup', warmup: true,
      }
    : mode === 'time'
      ? {
        sec: prev ? prev.sec : (work ? work.sec : (target.sec || 45)),
        w: rampTo(work ? (work.w || 0) : (target.weight || 0)),
        done: false, phase: 'warmup', warmup: true,
      }
      : {
        w: work?.w === null ? null : rampTo(work ? (work.w || 0) : (target.weight || 0)),
        r: work ? work.r : (prev ? prev.r : target.reps),
        done: false, phase: 'warmup', warmup: true,
      }
  // A unilateral exercise warms up per side too (issue #60): the warm-up row splits into L/R
  // like the work sets it ramps toward, each side logged and ticked on its own with its own
  // reps and effort. The reps `r` above is the combined total (the work set's, or the plan's
  // even target), so makeSideSet halves it the same way a work row is split; both sides share
  // the ramped weight. Only reps-mode warm-ups split — a timed hold or a cardio warm-up is not
  // per-side. makeSideSet spreads the row, so `phase`/`warmup` carry onto the side set.
  const warmRow: SetRow = mode === 'reps' && isPerSide(target) ? makeSideSet(warm) : warm
  if (work?.loadReason) warmRow.loadReason = work.w == null
    ? { kind: 'missing', cause: 'work', selected: null }
    : warmupReason(warmRow, work.w, warmRow.w ?? null, pick, isAssisted(target), prev?.w || 0)
  confirmRampSource(prev, warmRow)
  const next = rows.slice()
  next.splice(at, 0, warmRow)
  return next
}

// The set-number menu's "Make it a warm-up set": the row takes the shape insertWarmupRow gives a
// warm-up (its weight, reps and tick kept; drops, bursts, sides and effort dropped, since a
// warm-up has none) and moves to the end of the warm-ups, so it is numbered, rested and left out
// of progression and records like any other warm-up. A row that is one already is left alone.
// It is a warm-up you chose, so it is marked `edited` (workout-model.js markWarmupEdited).
// Only a straight set: a warm-up is one weight times one rep count, so a drop set would lose its
// drops and a rest-pause row would add its bursts into one inflated rep count. A per-side row
// (#575) stays per side, the way insertWarmupRow adds a warm-up to a unilateral exercise: each
// side keeps its own weight, reps and tick, so it can be made a work set again with nothing lost.
export const canBeWarmup = (row: MaybeRow): boolean => !!row && !isWarmupRow(row) && !isDropSet(row) && !isRestPauseSet(row)

// It is still the same set: its id (what the watches name it by, #1162), when it was ticked and
// edited, and the heart rate measured on it stay. Without the id a late tick or correction from a
// watch finds no such row and adds a second one, and the set is saved twice.
function keepIdentity(warm: SetRow, src: SetRow): void {
  for (const k of ['sid', 'at', 'eat', 'hr', 'restHr']) if (src[k] != null) warm[k] = src[k]
}

export function makeWarmupAt(rows: SetRow[], i: number): SetRow[] {
  const src = rows[i]!
  if (!canBeWarmup(src)) return rows
  if (isSideSet(src)) {
    const side = (v: SetRow) => ({ w: v.w || 0, r: v.r, done: !!v.done })
    const warm = syncSideAggregate({ phase: 'warmup', warmup: true, edited: true, sides: { L: side(src.sides.L), R: side(src.sides.R) } })
    keepIdentity(warm, src)
    return placeRow(rows, i, warm)
  }
  const warm = { w: src.w || 0, r: src.r, done: !!src.done, phase: 'warmup', warmup: true, edited: true }
  keepIdentity(warm, src)
  return placeRow(rows, i, warm)
}
// And back: "Count it as a working set" makes it the first work set.
export function makeWorkAt(rows: SetRow[], i: number): SetRow[] {
  const src = rows[i]
  if (!src || !isWarmupRow(src)) return rows
  const { phase, warmup, edited: _edited, ...work } = src
  return placeRow(rows, i, work)
}
// Takes row i out and puts `row` where the work sets begin.
const placeRow = (rows: SetRow[], i: number, row: SetRow): SetRow[] => {
  const next = rows.filter((_, j) => j !== i)
  const firstWork = next.findIndex(x => !isWarmupRow(x))
  next.splice(firstWork === -1 ? next.length : firstWork, 0, row)
  return next
}
