import { expect, it } from 'vitest'
import { recordCompletion } from './supersetFlow.js'
import { adaptiveRestSeconds } from './adaptive-rest.ts'
import { makeSideSet, toggleSide } from './workout-model.ts'
import { swapActiveExercise } from './active-exercise-swap.js'
import { buildCompletedWorkout, savedIntervals, sessionEnd } from './finish-workout.ts'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { copyRowAt } from './history/row-edit.ts'
import { changeSet } from './live-logging.ts'
import { mergeStates } from './sync-merge.ts'

const row = extra => ({ w: 40, r: 8, done: false, ...extra })
const entry = (id, sets, target = {}, sg) => ({ id, sets, target, sg })
const state = (...entries) => ({
  restSec: 120, unit: 'kg', workouts: [],
  active: { id: 'w', d: '2026-10-01', start: 1000, exposureStart: 1000, entries },
})
const tick = (S, idx, i, at) => {
  const r = S.active.entries[idx].sets[i]
  r.done = !r.done
  return recordCompletion(S, idx, i, undefined, at)
}
const finish = S => buildCompletedWorkout(S.active, { end: 900000 })
const intervals = w => Array.from(savedIntervals(w).values()).map(x => [x.to.id, x.seconds, x.diff])

it('compares elapsed time to the prescription even when the countdown adapted', () => {
  const S = state(entry('2330', [row(), row()], { repsMin: 10, reps: 15 }))
  const flow = tick(S, 0, 0, 10000)
  expect(adaptiveRestSeconds(S.active, 0, 0, flow)).toBe(150)
  tick(S, 0, 1, 165000)
  expect(intervals(finish(S))).toEqual([['2330', 155, 35]])
})

it('freezes the original rest and successor across interleaving, save, restore and factual correction', () => {
  const S = state(entry('a', [row(), row()]), entry('b', [row()]))
  tick(S, 0, 0, 10000)
  S.restSec = 0
  tick(S, 1, 0, 165000)
  tick(S, 0, 1, 180000)
  const w = JSON.parse(JSON.stringify(finish(S)))
  expect(intervals(w)).toEqual([['b', 155, 35], ['a', 15, 15]])
  expect(w.entries[0].sets[1]).not.toHaveProperty('nextAt')
  S.active = null
  S.workouts.push(w)
  editCompletedSession(S, 'w')
  S.active.entries[0].sets[0].r = 7
  saveWorkoutEdit(S)
  expect(intervals(S.workouts[0])).toEqual(intervals(w))
  editCompletedSession(S, 'w')
  S.active.entries.splice(1)
  saveWorkoutEdit(S)
  expect(intervals(S.workouts[0])).toEqual([])
  expect(copyRowAt(w.entries[0].sets, 0)[1]).not.toHaveProperty('plannedRest')
  expect(copyRowAt(w.entries[0].sets, 0)[1]).not.toHaveProperty('nextAt')
})

it('uses row, ramp, final warmup and transition decisions before timer changes', () => {
  const S = state(entry('a', [row({ warmup: true }), row({ warmup: true }), row({ restSec: 0 }), row()], {
    warmupRestSec: 25, restSec: 90, nextRestSec: 75,
  }), entry('b', [row()]))
  for (let i = 0; i < 4; i++) tick(S, 0, i, 10000 + i * 100000)
  tick(S, 1, 0, 410000)
  expect(intervals(finish(S))).toEqual([['a', 100, 75], ['a', 100, 10], ['a', 100, 100], ['b', 100, 25]])
})

it('preserves original links and rest through live corrections, recreation and sync', () => {
  const S = state(entry('2330', [row(), row(), row()], { restSec: 30 }),
    entry('10565', ['L', 'R', 'L', 'R'].map(side => ({ side, sec: 30 })), { mode: 'time', side: true, restSec: 60 }))
  tick(S, 0, 0, 10000)
  tick(S, 1, 1, 30000)
  tick(S, 1, 0, 70000)
  tick(S, 0, 1, 155000)
  tick(S, 0, 2, 200000)
  const expected = [['10565', 60, 30], ['2330', 85, 25], ['2330', 45, 15]]
  expect(intervals(finish(S))).toEqual(expected)
  const [lift, hold] = S.active.entries
  expect(changeSet(S, lift, 1, 'r', 11)).toBe(true)
  expect(changeSet(S, hold, 1, 'sec', 12)).toBe(true)
  const w = finish(JSON.parse(JSON.stringify(S)))
  const other = { workouts: [], unit: 'kg', restSec: 90 }
  const [saved] = mergeStates(other, { ...other, workouts: [w] }).workouts
  expect(saved.entries[1].sets[1]).toMatchObject({ sec: 12, at: 30000 })
  expect(saved.entries[0].sets[1]).toMatchObject({ r: 11, at: 155000 })
  expect(intervals(saved)).toEqual(expected)
})

it('keeps the first real pair interval when an unpaired hold was undone', () => {
  const S = state(entry('2330', [row()], { restSec: 30 }),
    entry('10565', ['L', 'R'].map(side => ({ side, sec: 30 })), { mode: 'time', side: true }))
  tick(S, 0, 0, 10000)
  tick(S, 1, 1, 40000)
  tick(S, 1, 1, 41000)
  tick(S, 1, 1, 71000)
  tick(S, 1, 0, 111000)
  const w = finish(S)
  expect(intervals(w)).toEqual([['10565', 101, 71]])
  expect(w.entries[1].sets[1]).not.toHaveProperty('holdUndo')
})

it.each([0, 15])('uses the %i second gap inside a superset and the round break only after the last member', gap => {
  const S = state(...['a','b'].map(id => entry(id, [row(), row()], { sgGap: gap, sgRest: 95 }, 'g')))
  tick(S, 0, 0, 10000)
  tick(S, 1, 0, 40000)
  tick(S, 0, 1, 140000)
  expect(intervals(finish(S))).toEqual([['b', 30, 30 - gap], ['a', 100, 5]])
})

it('counts a timed pair and a rep pair once at completion and ignores a partial pair', () => {
  const pair = () => row({ sides: { L: row(), R: row() } })
  const S = state(entry('timed', ['L','R'].map(side => ({ side, sec: 15 })), { mode: 'time' }),
    entry('rep', [pair(), pair()]), entry('a', [row()]))
  tick(S, 0, 1, 3000)
  tick(S, 0, 0, 19000)
  const sides = S.active.entries[1].sets
  sides[0].sides.L.done = true
  recordCompletion(S, 1, 0, 'L', 25000)
  sides[0].sides.R.done = sides[0].done = true
  recordCompletion(S, 1, 0, 'R', 60000)
  sides[1].sides.R.done = true
  recordCompletion(S, 1, 1, 'R', 66000)
  tick(S, 2, 0, 190000)
  expect(intervals(finish(S))).toEqual([['rep', 41, -79], ['a', 130, 10]])
})

it('blocks ambiguity, paused spans, missing events and Undo, without bridging through them', () => {
  const S = state(entry('a', [row(), row(), row(), row(), row()]))
  for (let i = 0; i < 5; i++) tick(S, 0, i, 2000 + i * 10000)
  const w = S.active
  w.pauses = [{ from: 15000, to: 20000 }]
  expect(intervals(finish(S))).toHaveLength(3)
  w.pauses = []
  const rows = w.entries[0].sets
  delete rows[1].plannedRest
  expect(intervals(finish(S))[1][2]).toBeNull()
  delete rows[1].at
  expect(intervals(finish(S))).toHaveLength(0)
  rows[1].at = rows[2].at
  expect(intervals(finish(S))).toHaveLength(1)
  rows[1].at = 12000
  tick(S, 0, 1, 52000)
  expect(intervals(finish(S))).toHaveLength(2)
  tick(S, 0, 1, 62000)
  expect(intervals(finish(S))).toHaveLength(2)
})

it('freezes zero when Continue is followed by an added exercise', () => {
  const S = state(entry('a', [row()]))
  expect(tick(S, 0, 0, 10000)).toMatchObject({ seconds: 0, workoutDone: true })
  S.active.entries.push(entry('b', [row()]))
  tick(S, 1, 0, 100000)
  expect(intervals(finish(S))).toEqual([['b', 90, 90]])
})

it.each(['L', 'R'])('trims to the surviving limb after Undo %s without changing the Finish time', undo => {
  const S = state(entry('a', [makeSideSet(row())], { side: true }))
  const rows = S.active.entries[0].sets
  const minute = 60000
  const log = (side, n) => {
    rows[0] = toggleSide(rows[0], side)
    recordCompletion(S, 0, 0, side, n * minute)
  }
  log('L', 10)
  log('R', 11)
  expect(rows[0].at).toBe(11 * minute)
  log(undo, 15)
  const at = (undo === 'L' ? 11 : 10) * minute, completedAt = 41 * minute
  const saved = buildCompletedWorkout(S.active, { end: sessionEnd(S.active, completedAt), completedAt })
  expect(saved).toMatchObject({ end: at, completedAt })
  const part = saved.entries[0].sets[0]
  expect(part.at).toBe(at)
  expect(part.sides[undo]).not.toHaveProperty('at')
  expect(part.sides[undo === 'L' ? 'R' : 'L'].at).toBe(at)
  expect(part).not.toHaveProperty('plannedRest')
  expect(intervals(saved)).toEqual([])
})

it('does not use the surviving limb’s time for a pair rechecked in saved history', () => {
  const S = state(entry('x', [row()]), entry('pair', [makeSideSet(row())]), entry('y', [row(), row()]))
  const log = (side, at) => {
    const sets = S.active.entries[1].sets
    sets[0] = toggleSide(sets[0], side)
    recordCompletion(S, 1, 0, side, at)
  }
  tick(S, 0, 0, 10000)
  log('R', 20000)
  log('L', 30000)
  tick(S, 2, 0, 40000)
  tick(S, 2, 1, 50000)
  S.workouts.push(finish(S))
  S.active = null
  expect(intervals(S.workouts[0])).toEqual([['pair', 20, -100], ['y', 10, -110], ['y', 10, -110]])
  editCompletedSession(S, 'w')
  log('R', 910000)
  saveWorkoutEdit(S)
  editCompletedSession(S, 'w')
  log('R', 920000)
  const saved = saveWorkoutEdit(S)
  expect(intervals(saved)).toEqual([['y', 10, -110]])
  const pair = saved.entries[1].sets[0]
  expect(pair.sides.L.at).toBe(30000)
  expect(pair.sides.R).not.toHaveProperty('at')
  expect(pair).not.toHaveProperty('at')
})

it('does not join across an undone exercise after replacement and recreation', () => {
  const S = state(...['x', 'y', 'z', 'w'].map(id => entry(id, [row()])))
  for (let i = 0; i < 4; i++) tick(S, i, 0, 10000 * (i + 1))
  tick(S, 1, 0, 50000)
  expect(swapActiveExercise(S.active, 1, { ...entry('b', [row()]), sessionOnly: true })).toBeTruthy()
  const saved = finish(JSON.parse(JSON.stringify(S)))
  expect(intervals(saved)).toEqual([['w', 10, -110]])
  expect(saved).not.toHaveProperty('undoneAt')
})

it('invalidates the later logical boundary when the earlier timed side is undone', () => {
  const S = state(entry('time', ['L', 'R'].map(side => ({ side, sec: 5 })), { mode: 'time' }),
    entry('x', [row()]), entry('y', [row()]))
  tick(S, 0, 0, 10000)
  tick(S, 1, 0, 20000)
  tick(S, 0, 1, 30000)
  tick(S, 2, 0, 40000)
  tick(S, 0, 0, 50000)
  expect(intervals(finish(S))).toEqual([])
  tick(S, 0, 0, 60000)
  expect(intervals(finish(S))).toEqual([])
})

it('sorts by event time and refuses chronology outside the exposure', () => {
  const S = state(entry('x', [row()]), entry('y', [row()]), entry('z', [row()]))
  tick(S, 0, 0, 40000)
  tick(S, 1, 0, 30000)
  tick(S, 2, 0, 10000)
  expect(intervals(finish(S))).toEqual([['y', 20, 20], ['x', 10, -110]])
  S.active.entries[1].sets[0].at = 500
  expect(intervals(finish(S))).toEqual([])
})
