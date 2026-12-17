import { expect, it } from 'vitest'
import type { Entry, SetRow, Workout } from '../types/model.ts'
import { adaptiveRestSeconds } from './adaptive-rest.ts'
import { swapActiveExercise } from './active-exercise-swap.js'
import { recordCompletion } from './supersetFlow.js'
import { outboundState, stateJson } from './state-json.js'
import { copyRowAt } from './history/row-edit.ts'
import { buildCompletedWorkout } from './finish-workout.ts'
import { buildSessionEntries } from './session-start.js'
import { readSession } from './progression.ts'

const row = (r = 9): SetRow => ({ w: 20, r, done: false })
const entry = (target: Entry['target'] = { reps: 15, repsMin: 10 }, sets = [row(), row(), row()]): Entry =>
  ({ id: '2330', target, sets })
const workout = (...entries: Entry[]): Workout => ({ id: 'live', d: '2026-11-05', start: 1, exposureStart: 1, entries })
const member = (id: string, sets: SetRow[], target = {}) => ({
  ...entry({ repsMin: 10, reps: 15, sgGap: 5, sgRest: 60, ...target }, sets), id, sg: 'round',
})

function tick(active: Workout, idx = 0, i = 0, restSec = 60) {
  const set = active.entries[idx]!.sets[i]!
  set.done = !set.done
  const flow = recordCompletion({ active, restSec }, idx, i, null, 1000 + i * 100 + idx)
  if (!flow?.unit) return flow?.seconds
  return adaptiveRestSeconds(active, idx, i, { ...flow, unit: flow.unit })
}

it('uses the resolved interval once, only for a strict miss with more work here', () => {
  for (const [r, expected] of [[9, 90], [10, 60], [11, 60], [15, 60], [0, 60]] as const) {
    const a = workout(entry(undefined, [row(r), row(r), row()]))
    expect(tick(a)).toBe(expected)
    expect(tick(a, 0, 1)).toBe(expected)
    expect(tick(a, 0, 2)).toBe(0)
    expect(a.entries[0]!.sets.map(s => s.plannedRest)).toEqual([60, 60, 0])
  }
  expect(tick(workout(entry({ reps: 10, restOff: true })))).toBe(0)
  expect(tick(workout(entry({ reps: 10, restSec: 900 })))).toBe(930)
  expect(tick(workout(entry({ reps: 10, restSec: 75 }, [{ ...row(), restSec: 0 }, row()])))).toBe(0)
  expect(tick(workout(entry({ reps: 10, restSec: 75 }, [{ ...row(), restSec: 32 }, row()])))).toBe(62)
  expect(tick(workout(entry({ reps: 10, nextRestSec: 78 }, [row()]), entry()))).toBe(78)
  expect(tick(workout(entry(undefined, [row(), { ...row(), warmup: true }])))).toBe(60)
})

it('uses prescribed bounds, not a revealed hint, deload status or weight validity', () => {
  for (const target of [{}, { reps: 0 }, { reps: 5, repsMin: 10 }, { reps: 10.5 }, { mode: 'time', reps: 10 },
    { mode: 'distance', reps: 10 }, { mode: 'cardio', reps: 10 }]) expect(tick(workout(entry(target)))).toBe(60)
  const e = entry({ reps: 13, holdSec: 3 }, [{ ...row(10), w: null, repOrigin: 'revealed' }, row(), row()])
  e.planned = { policy: 'adp', repsMin: 10, reps: 15 }
  e.deload = true
  const a = workout(e)
  expect(tick(a)).toBe(60)
  expect(tick(a, 0, 1)).toBe(90)
  expect(tick(workout(entry({ bodyweight: true, reps: 10, repsMax: 15 })))).toBe(90)
  expect(tick(workout(entry({ reps: 10 }, [row(10), row()])))).toBe(60)
  const help = entry({ reps: 7, weight: 5 }, [{ ...row(6), floor: 5 }, row()])
  help.id = '0017'
  help.planned = { policy: 'adp', resistance: 'assisted', repsMin: 6, reps: 10 }
  expect(tick(workout(help))).toBe(90)
})

it('uses a progressed single count and the current undulating day, but keeps a range minimum', () => {
  const next = (cfg: Entry['target'], reps: number) => {
    const a = workout()
    const routine = { id: 'r', ex: [{ id: '2330', sets: 2, prog: 'linear', reps: 10, ...cfg }] }
    const previous = buildSessionEntries({ active: a, workouts: [] }, routine)[0]
    previous.sets.forEach((s: SetRow) => { s.done = true })
    const history = { ...a, id: 'prev', d: '2026-11-04', routineId: 'r', entries: [previous] }
    a.entries = buildSessionEntries({ active: a, workouts: [history] }, routine)
    const e = a.entries[0]!
    e.sets[0]!.r = reps
    return [e.target?.reps, tick(a)]
  }
  expect(next({ id: '0662', bodyweight: true }, 10)).toEqual([11, 90])
  expect(next({ id: '0662', bodyweight: true, repsMax: 15 }, 10)).toEqual([11, 60])
  expect(next({ weight: 25, prog: 'undulating' }, 6)).toEqual([6, 60])
  expect(next({ weight: 25, prog: 'undulating' }, 5)).toEqual([6, 90])
})

it.each([
  { cfg: { id: '0652', prog: 'ladder', bodyweight: true, reps: 10, repsMax: 15 }, first: 5, goal: 6 },
  { cfg: { id: '2330', prog: 'undulating', weight: 50, reps: 12, repsMin: 8 }, first: 12, goal: 7 },
  { cfg: { id: '2330', prog: 'steady', weight: 50, reps: 12, repsMin: 9 }, first: 9, goal: 10, rest: 35 },
])('uses the actual $cfg.prog count even with a stored range', ({ cfg, first, goal, rest = 60 }) => {
  const routine = { id: 'r', ex: [{ ...cfg, sets: 2 }] }
  const history = { ...workout(), id: 'prev', d: '2026-11-04', routineId: 'r' }
  history.entries = buildSessionEntries({ active: history, workouts: [] }, routine)
  const previous = history.entries[0]!
  previous.sets.forEach(s => { s.done = true })
  expect(readSession(previous)).toMatchObject({ goal: first, ok: true })
  for (const actual of [goal - 1, goal, goal + 1]) {
    const active = workout()
    active.entries = buildSessionEntries({ active, workouts: [history] }, routine)
    const e = active.entries[0]!
    expect(e.target?.reps).toBe(goal)
    expect(e.planned).toMatchObject({ policy: cfg.prog, reps: cfg.reps })
    e.sets[0]!.r = actual
    expect(readSession({ ...e, sets: e.sets.map(s => ({ ...s, done: true })) })).toMatchObject({ goal, ok: actual >= goal })
    expect(tick(active, 0, 0, rest)).toBe(actual < goal ? rest + 30 : rest)
    expect(e.sets[0]!.plannedRest).toBe(rest)
  }
})

it('requires a real undulating day to replace a range with one count', () => {
  for (const [dup, reps, actual, expected] of [
    [0, 12, 9, 90], [2, 18, 16, 90], [undefined, 12, 9, 60], [3, 12, 9, 60],
  ] as const) {
    const e = entry({ dup, reps, repsMin: 8 }, [row(actual), row()])
    e.planned = { policy: 'undulating', reps: 12, repsMin: 8 }
    expect(tick(workout(e))).toBe(expected)
  }
})

it('resolves ordinary ordinals and replacement counts before the old plan', () => {
  const a = workout(entry({ reps: 8, rowReps: [10, 9] }, [{ ...row(), warmup: true }, row(), row(), row()]))
  expect(tick(a)).toBe(60)
  expect(tick(a, 0, 1)).toBe(90)
  expect(tick(a, 0, 2)).toBe(60)
  const target = { rid: 'r', d: a.d, unit: 'kg', ex: [{ id: '2330', rows: [{ w: 20, r: 10 }, { w: 20, r: 9 }] }] }
  a.entries = buildSessionEntries({ active: a, workouts: [], sessionTargets: { t: target } }, { id: 'r', ex: [{ id: '2330', reps: 8, sets: 2 }] })
  a.entries[0]!.sets[0]!.r = 9
  expect(tick(a)).toBe(90)
  expect(JSON.stringify(buildCompletedWorkout(a))).not.toContain('prescribedReps')
})

it('requires both actual limbs and divides a planned total only once', () => {
  for (const [l, r, expected] of [[9, 12, 90], [12, 9, 90], [10, 10, 60]] as const) {
    const pair = { sides: { L: { r: l, done: true }, R: { r, done: true } } }
    const a = workout(entry({ reps: 30, repsMin: 20, side: true }, [pair, row()]))
    expect(tick(a)).toBe(expected)
    pair.sides.R.done = false
    expect(adaptiveRestSeconds(a, 0, 0, { seconds: 60, unit: [0] })).toBe(60)
  }
})

it.each([false, true])('keeps the base rest when only B is complete (after Undo: %s)', undo => {
  const a = workout(member('2330', [row(undo ? 10 : 9), row(10), row()]), member('0189', [row(9), row(10), row()]))
  if (undo) {
    expect(tick(a)).toBe(5)
    expect(tick(a, 1)).toBe(90)
    tick(a, 1)
    tick(a)
  }
  expect(tick(a, 1)).toBe(60)
  expect(tick(a)).toBe(5)
  expect(tick(a, 0, 1)).toBe(5)
  expect(tick(a, 1, 1)).toBe(60)
})

it('matches one working set per member even when A logs ahead after its warm-up', () => {
  const a = workout(member('2330', [{ ...row(), warmup: true }, row(10), row(9), row()]),
    member('0189', [row(10), row(10), row()]))
  tick(a)
  expect(tick(a, 0, 1)).toBe(5)
  expect(tick(a, 0, 2)).toBe(5)
  expect(tick(a, 1)).toBe(60)
  expect(tick(a, 1, 1)).toBe(90)
})

it('requires both sides of a timed partner again after Undo', () => {
  const a = workout(member('0463', ['L', 'R', 'L', 'R'].map(side => ({ side, sec: 30 })), { mode: 'time' }),
    member('0189', [row(), row()]))
  expect(tick(a)).toBe(10)
  expect(tick(a, 0, 1)).toBe(5)
  expect(tick(a, 1)).toBe(90)
  tick(a, 0, 1)
  tick(a, 1)
  expect(tick(a, 1)).toBe(60)
})

it('closes uneven rounds once, including warm-up and zero boundaries, without carrying a miss', () => {
  for (const end of ['hit', 'miss', 'warm', 'off']) {
    const a = workout(member('2330', [row(), row(10), row()]), member('0189', [
      { ...row(end === 'miss' ? 9 : 10), warmup: end === 'warm', ...(end === 'off' ? { restSec: 0 } : {}) }, row(10),
    ]))
    expect(tick(a)).toBe(5)
    expect(tick(a, 1)).toBe(end === 'warm' ? 60 : end === 'off' ? 0 : 90)
    expect(tick(a, 0, 1)).toBe(5)
    expect(tick(a, 1, 1)).toBe(60)
    expect(tick(a, 0, 2)).toBe(0)
  }
  const spent = workout(member('2330', [row()]), member('0189', [row(10), row()]))
  expect(tick(spent)).toBe(5)
  expect(tick(spent, 1)).toBe(60)
})

it('reads current completed evidence in this contiguous unit, even when a timed pair closes it', () => {
  for (const hit of [false, true]) {
    const a = workout(member('2330', [row(hit ? 9 : 10), row()]),
      member('0463', ['L', 'R', 'L', 'R'].map(side => ({ side, sec: 30 })), { mode: 'time' }),
      entry(), member('0189', [{ ...row(), done: true, restRound: 1 }, row()]))
    expect(tick(a)).toBe(5)
    expect(tick(a, 1, 1)).toBe(10)
    const earlier = a.entries[0]!.sets[0]!
    earlier.r = hit ? 10 : 9
    const restored = JSON.parse(stateJson({ active: a })).active as Workout
    expect(tick(restored, 1)).toBe(hit ? 60 : 90)
    expect(restored.entries[1]!.sets[0]).toMatchObject({ restRound: 1, closesRound: true })
    expect(restored.entries[1]!.sets[1]).not.toHaveProperty('restRound')
    expect(copyRowAt([earlier], 0)[1]).not.toHaveProperty('restRound')
    for (const out of [outboundState({ active: restored }), buildCompletedWorkout(restored)]) {
      expect(JSON.stringify(out)).not.toMatch(/restRound|closesRound/)
    }
    expect(earlier.restRound).toBe(1)
  }
})

it('a recheck stays in its original round and cannot borrow a later miss', () => {
  const a = workout(member('2330', [row(10), row(), row()]), member('0189', [row(10), row(10), row()]))
  tick(a)
  expect(tick(a, 1)).toBe(60)
  tick(a, 0, 1)
  tick(a, 1)
  expect(tick(a, 1)).toBe(60)
  expect(tick(a, 1, 1)).toBe(90)
  expect(a.entries[1]!.sets.map(s => s.restRound)).toEqual([1, 2, undefined])
})

it('remembers a consumed boundary across repeated swaps before the next round starts', () => {
  const a = workout(member('2330', [row(), row(10), row()]), member('0294', [row(10), row()]),
    entry(), { ...member('0189', [row()]), swappedThroughRound: 9 })
  tick(a)
  expect(tick(a, 1)).toBe(90)
  tick(a, 1)
  for (const id of ['0289', '0025']) {
    expect(swapActiveExercise(a, 1, member(id, [row(10), row()]))).toMatchObject({ inserted: false })
    expect(a.entries[1]!.sets[0]).not.toHaveProperty('restRound')
  }
  const reopened = JSON.parse(stateJson({ active: a })).active as Workout
  expect(tick(reopened, 0, 1)).toBe(5)
  expect(tick(reopened, 1)).toBe(60)
  expect(reopened.entries[1]!.sets[0]!.restRound).toBe(2)
  expect(JSON.stringify(outboundState({ active: reopened }))).not.toContain('swappedThroughRound')
})

it('does not extend from an absent or ambiguous round in a partially restored workout', () => {
  const a = workout(member('2330', [row(), row()]), member('0189', [row(10), row()]))
  tick(a)
  const hit = a.entries[1]!.sets[0]!
  hit.done = true
  const flow = { seconds: 60, unit: [0, 1], step: { roundDone: true } }
  expect(adaptiveRestSeconds(a, 1, 0, flow)).toBe(60)
  hit.restRound = 1
  expect(adaptiveRestSeconds(a, 0, 0, flow)).toBe(60)
  hit.closesRound = true
  a.entries[0]!.sets[0]!.closesRound = true
  expect(adaptiveRestSeconds(a, 1, 0, flow)).toBe(60)
})
