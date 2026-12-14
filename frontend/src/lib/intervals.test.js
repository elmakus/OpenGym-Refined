import { expect, it } from 'vitest'
import { recordCompletion } from './supersetFlow.js'
import { buildCompletedWorkout, savedIntervals } from './finish-workout.ts'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { copyRowAt } from './history/row-edit.ts'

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
