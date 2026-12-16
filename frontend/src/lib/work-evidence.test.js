import { expect, it } from 'vitest'
import { registerCustom } from './exercises.ts'
import { EXALIAS } from './exercises-data.js'
import { exerciseKey, repBounds, resistanceOf, massAt, indexedWork, actual, priorWork, compatible, originalBounds, allRequired } from './work-evidence.ts'

const start = new Date(2026, 4, 31, 9).getTime()
const planned = { reps: 12, repsMin: 8, sets: 4, policy: 'adp', first: true }
const row = { done: true, r: 9, w: 40 }
const e = { id: '2330', sets: [row], planned }
const session = { entries: [e], start: start - 5000, completedAt: start - 1 }
const alias = Object.keys(EXALIAS)[0]

it('resolves catalogue aliases and actual merge redirects only', () => {
  expect(exerciseKey({}, alias)).toBe(EXALIAS[alias])
  expect(exerciseKey({ exMerged: { custom: { into: alias } } }, 'custom')).toBe(EXALIAS[alias])
  expect(exerciseKey({ exAliases: { custom: [alias] } }, 'custom')).toBe('custom')
})

it('reads exact per-limb loaded and bodyweight targets including singletons', () => {
  expect(repBounds({ ...planned, side: true })).toEqual([4, 6])
  expect(repBounds({ id: '0652', reps: 8, repsMax: 10 })).toEqual([8, 10])
  expect(repBounds({ reps: 7 })).toEqual([7, 7])
  expect(repBounds({ reps: 7, side: true })).toBeNull()
  expect(repBounds({ reps: 10, repsMin: 12 })).toBeNull()
})

it('keeps full-body, unknown and externally loaded movement meanings distinct', () => {
  expect(resistanceOf({ id: '0017' })).toBe('assisted')
  expect(resistanceOf({ id: '0652' })).toBe('body')
  expect(resistanceOf({ id: '0841' })).toBe('weighted')
  expect(resistanceOf({ id: '1755' })).toBe('unknown')
  expect(resistanceOf(e)).toBe('external')
})

it('prefers check-in, preserves frozen unknown and uses measured time within 30 elapsed days', () => {
  const S = { bodyweight: [
    { d: '2026-05-01', ins: [{ w: 72, id: 'x', at: '09:00', t: start + 99 }] },
    { d: '2026-05-31', ins: [{ w: 0, id: 'o', at: '08:59' }, { w: 99, id: 'future', at: '09:01' }] },
  ] }
  expect(massAt(S, { start, bw: 80, mass: 70 })).toBe(80)
  expect(massAt(S, { start, mass: null })).toBeNull()
  expect(massAt(S, { start, mass: 70 })).toBe(70)
  expect(massAt(S, { start: start + 60000, exposureStart: start })).toBe(72)
  expect(massAt(S, { start: start + 1 })).toBeNull()
})

it('preserves holes before filtering invalid, warmup, special and partial work', () => {
  const partial = { workIndex: 1, sides: { L: row, R: { ...row, done: false } } }
  const sets = [{ warmup: true }, { done: false, workIndex: 0 }, { type: 'dropset' }, partial, row, { ...row, workIndex: 4 }]
  expect(indexedWork(sets)).toEqual([sets[1], partial, , , sets[5]])
  expect(actual(partial)).toBeNull()
  expect(actual(partial, 'L')).toEqual({ w: 40, r: 9 })
  expect(actual({ sides: { L: row, R: { ...row, r: 6 } } })).toEqual({ w: 40, r: 6 })
  expect(actual({ sides: { L: row, R: { ...row, w: 42 } } })).toBeNull()
  for (const w of [null, undefined, '', NaN, -1]) expect(actual({ ...row, w })).toBeNull()
  expect(actual({ ...row, w: 0 })).toEqual({ w: 0, r: 9 })
  expect(actual({ ...row, r: 0 })).toBeNull()
})

it('uses actual completion before original start, excludes deloads and incompatible shapes, ignores routine', () => {
  const workouts = [session, { ...session, excludeFromProgression: true },
    { ...session, completedAt: start, end: start - 1 },
    ...[{ noProg: true }, { deload: true }, { target: { side: true } }, { override: true }].map(p => ({ ...session, entries: [{ ...e, ...p }] })),
  ]
  const prior = priorWork({ workouts }, e, start)
  expect(prior).toHaveLength(2)
  expect(prior[1].entry.override).toBe(true)
  expect(prior[0].entry).toBe(e)
  expect(compatible({ ...e, rid: 'r', planned: { ...planned, sets: 2 } }, e)).toBe(true)
  for (const p of [{ first: false }, { policy: 'double' }, { repsMin: 9 }]) {
    expect(compatible({ ...e, planned: { ...planned, ...p } }, e)).toBe(false)
  }
})

import { makeSideSet, setSideField, syncSideAggregate } from './workout-model.ts'

it('retains missing loads, explicit zero and independent draft provenance on both limbs', () => {
  let pair = makeSideSet({ w: null, r: 20 })
  expect(pair.w).toBeNull()
  expect(pair.sides.L.w).toBeNull()
  pair = setSideField(pair, 'L', 'repOrigin', 'revealed')
  pair = setSideField(pair, 'L', 'w', 0)
  expect(syncSideAggregate(pair).sides.L).toMatchObject({ w: 0, repOrigin: 'revealed' })
  expect(pair.sides.R.w).toBeNull()
})

import { buildSessionEntries, plannedConfigOf } from './session-start.js'
import { buildCompletedWorkout, savedIntervals } from './finish-workout.ts'
import { finishCompare } from './finish-compare.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { changeSet, toggleLogged } from './live-logging.ts'
import { recordCompletion } from './supersetFlow.js'
import { forecast, fractionAt } from './nuzzo.ts'
import { strengthTrends } from './strength-trends.ts'
import { awardGroups } from './exercise-groups.ts'

it.each([false, true])('reopens corrected work at its original ordinal after an Own ramp (Undo first: %s)', undo => {
  const routine = { id: 'r', ex: [{ id: '2330', sets: 2, repsMin: 8, reps: 12, inc: 2.5, prog: 'adp',
    warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }] }
  const active = { id: 'w', routineIds: ['r'], d: '2026-05-31', start, exposureStart: start }
  const S = { unit: 'kg', routines: [routine], workouts: [], active }
  active.entries = buildSessionEntries(S, routine)
  const [entry] = active.entries
  expect(changeSet(S, entry, 0, 'w', 50)).toBe(true)
  for (const [i, reps] of [[1, 10], [2, 12]]) {
    expect(changeSet(S, entry, i, 'r', reps)).toBe(true)
    expect(toggleLogged(S, entry, i)).toBe(true)
    recordCompletion(S, 0, i, undefined, start + i * 1000)
  }
  expect(changeSet(S, entry, 2, 'r', 13)).toBe(true)
  if (undo) {
    expect(toggleLogged(S, entry, 1)).toBe(true)
    recordCompletion(S, 0, 1)
  }
  const w = JSON.parse(JSON.stringify(buildCompletedWorkout(active, { end: start + 3000 })))
  S.workouts.push(w)
  S.active = null
  const [warmup, first, second] = w.entries[0].sets
  expect(warmup.workIndex).toBeUndefined()
  expect(first).toMatchObject({ done: !undo, workIndex: 0 })
  expect(second).toMatchObject({ done: true, workIndex: 1, w: 50, r: 13, at: start + 2000 })
  expect(second.repOrigin).toBeUndefined()
  expect(finishCompare(S, w)[0]).toMatchObject({ last: null, trend: null,
    next: { w: undo ? null : 52.5, kind: undo ? null : 'up' } })
  S.active = { id: 'later', start: start + 4000 }
  const [next] = buildSessionEntries(S, routine)
  expect(next.target.weight).toBe(undo ? null : 52.5)
  expect(forecast(S, next, 0, 50)).toBe(undo ? null : 10)
  expect(forecast(S, next, 1, 50)).toBe(13)
  const points = strengthTrends(S, 0, w.d)[0].exercises[0].points
  expect(points).toHaveLength(1)
  if (undo) expect(points[0].index).toBeCloseTo(71.873055)
})

it('retains both right-side facts but no pair evidence after correcting R1 and undoing L1', () => {
  const routine = { id: 'pair', ex: [{ id: '2330', side: true, sets: 2, repsMin: 16, reps: 24, prog: 'adp',
    members: [{ id: '0652' }, { id: '0841' }] }] }
  const active = { id: 'w', routineIds: ['pair'], d: '2026-05-31', start, exposureStart: start }
  const S = { unit: 'kg', routines: [routine], workouts: [], active, hideSuggestedReps: true }
  active.entries = buildSessionEntries(S, routine)
  const [entry] = active.entries
  const tick = (i, side, time) => {
    expect(toggleLogged(S, entry, i, side)).toBe(true)
    recordCompletion(S, 0, i, side, start + time)
  }
  expect(changeSet(S, entry, 0, 'w', 50, 'R')).toBe(true)
  changeSet(S, entry, 0, 'r', 15, 'R')
  tick(0, 'R', 1000)
  changeSet(S, entry, 0, 'r', 10, 'L')
  tick(0, 'L', 2000)
  expect(changeSet(S, entry, 1, 'w', 55, 'R')).toBe(true)
  tick(1, 'R', 3000)
  changeSet(S, entry, 0, 'r', 13, 'R')
  tick(0, 'L', 4000)
  const w = JSON.parse(JSON.stringify(buildCompletedWorkout(active, { end: start + 5000 })))
  S.workouts.push(w)
  S.active = null
  const [saved] = w.entries
  expect(saved.sets.map(s => [s.workIndex, s.sides.R.at, s.sides.R.repOrigin])).toEqual([[0, start + 1000, undefined], [1, start + 3000, undefined]])
  expect(finishCompare(S, w)[0]).toMatchObject({ today: [{ side: 'R', w: 50, r: 13 }, { side: 'R', w: 55, r: 15 }],
    next: { manual: true, kind: null } })
  expect(awardGroups(S, w, start + 5000)).toEqual([])
  expect(savedIntervals(w).size).toBe(0)
  expect(strengthTrends(S, 0, w.d)[0].exercises[0].points).toEqual([])
  S.active = { id: 'later', start: start + 6000 }
  const [next] = buildSessionEntries(S, routine)
  expect(next.target.weight).toBeNull()
  for (const [i, load, reps] of [[0, 50, 13], [1, 55, 15]]) {
    expect(forecast(S, next, i, load, 'R')).toBe(reps)
    expect(forecast(S, next, i, load, 'L')).toBeNull()
  }
})

it('keeps original position, prescription, clocks, mass and ordinals through partial Finish and correction', () => {
  const routine = { id: 'r', ex: [{ id: '0025', reps: 7 }, { id: '2330', reps: 12, sets: 2, prog: 'off' }] }
  const entries = buildSessionEntries({ workouts: [] }, routine)
  const work = entries[1]
  work.sets[1] = { ...row, repOrigin: 'manual' }
  work.deload = true
  work.sessionTarget = { id: 'example' }
  const w = buildCompletedWorkout({ id: 'w', d: '2026-05-31', start: start + 1000, exposureStart: start, mass: null, entries },
    { end: start + 2000, completedAt: start + 5000 })
  expect(w).toMatchObject({ exposureStart: start, mass: null, completedAt: start + 5000, end: start + 2000 })
  expect(w.entries).toHaveLength(1)
  expect(w.entries[0]).toMatchObject({
    planned: { first: false, policy: 'off', resistance: 'external', reps: 12, sets: 2 },
    deload: true, override: true,
  })
  expect(w.entries[0].sets[1]).toEqual({ ...row, workIndex: 1 })
  const S = { routines: [routine], workouts: [w] }
  S.active = editCompletedSession(S, w)
  const sets = S.active.entries[0].sets
  sets[1].r = 11
  sets.shift()
  const saved = saveWorkoutEdit(S)
  expect(saved).toMatchObject({ exposureStart: start, completedAt: start + 5000, mass: null })
  const corrected = saved.entries[0]
  expect(corrected.sets).toEqual([{ ...row, workIndex: 1, r: 11 }])
  expect(actual(indexedWork(corrected.sets)[0])).toBeNull()
  expect(allRequired(corrected, 2, 9)).toBe(false)
  editCompletedSession(S, saved).entries[0].sets = [row]
  const unplanned = saveWorkoutEdit(S).entries[0]
  expect(unplanned.sets).toEqual([row])
  expect(indexedWork(unplanned.sets)).toHaveLength(0)
})

it('keeps the technical identity of renamed custom exercises and native unloaded equipment', () => {
  expect(exerciseKey({}, '0001')).toBe(exerciseKey({}, '2476'))
  expect(resistanceOf({ id: '0857' })).toBe('unweighted')
  registerCustom([
    { id: 'help', n: 'New name', eq: 'leverage machine', assisted: true, fullBody: true },
    { id: 'other', n: 'Weighted pull-up', eq: 'weighted', fullBody: false },
  ])
  try {
    expect(resistanceOf({ id: 'help' })).toBe('assisted')
    expect(resistanceOf({ id: 'other' })).toBe('unknown')
  } finally { registerCustom([]) }
})

it('resolves omitted loaded bounds with the inherited policy before dividing by limb', () => {
  const slot = { id: e.id, sets: 3, reps: 15 }
  for (const prog of ['adp', 'double', 'triple', 'steady']) {
    const [entry] = buildSessionEntries({ workouts: [], progDefault: prog }, { id: 'r', ex: [slot] })
    expect(originalBounds(entry)).toEqual([13, 15])
  }
  expect(repBounds({ ...slot, prog: 'accumulation' })).toEqual([13, 15])
  const [paired, single] = buildSessionEntries({ workouts: [] }, { id: 'r', prog: 'adp',
    ex: [{ ...slot, side: true, reps: 30 }, { ...slot, id: '0025', repsMin: 15 }] })
  expect(originalBounds(paired)).toEqual([14, 15])
  expect(plannedConfigOf(paired)).toMatchObject({ repsMin: 28, reps: 30 })
  expect(originalBounds(single)).toEqual([15, 15])
  expect(originalBounds({ ...single, target: { ...single.target, reps: 11 } })).toEqual([15, 15])
})

it('recomputes evidence after a limb correction without revoking an earned stage', () => {
  const cfg = { id: '2330', side: true, repsMin: 16, reps: 24, sets: 1, prog: 'adp', inc: 2.5 }
  const routine = { id: 'r', ex: [{ ...cfg, members: [{ id: '0652' }, { id: '0841' }] }] }
  const S = { workouts: [], routines: [routine], unit: 'kg' }
  const [entry] = buildSessionEntries(S, routine)
  const limb = { done: true, r: 12, w: 50 }
  entry.sets = [syncSideAggregate({ sides: { L: limb, R: limb }, at: start + 100 })]
  const w = buildCompletedWorkout({ id: 'w', d: '2026-05-31', start, exposureStart: start, entries: [entry] }, { end: start + 200 })
  S.workouts.push(w)
  expect(awardGroups(S, w, start + 200)).toEqual([['2330', '0652']])
  const next = () => buildSessionEntries({ ...S, active: { start: start + 300 } }, { id: 'other', ex: [cfg] })[0]
  expect(next().sets[0].w).toBe(52.5)
  const [edit] = editCompletedSession(S, w).entries
  expect(changeSet(S, edit, 0, 'r', 9, 'R')).toBe(true)
  for (const side of ['L', 'R']) expect(changeSet(S, edit, 0, 'w', 40, side)).toBe(true)
  const saved = saveWorkoutEdit(S)
  expect(saved.entries[0].sets[0]).toMatchObject({ workIndex: 0, at: start + 100, w: 40, r: 21 })
  expect(next().sets[0].w).toBe(40)
  expect(forecast({ ...S, active: { start: start + 300 } }, next(), 0, 40, 'R')).toBe(9)
  const trend = strengthTrends(S, 0, w.d)[0].exercises[0]
  expect(trend.points[0].index).toBeCloseTo(20 / fractionAt(cfg.id, 14) + 20 / fractionAt(cfg.id, 11))
  expect(buildSessionEntries(S, routine)[0].id).toBe('0652')
})

it('uses measurement time including untimed noon and breaks ties by edit stamp', () => {
  const ins = [{ id: 'm', at: '09:00', w: 79, t: 8 }, { id: 'n', w: 80, t: 5 }]
  const S = { bodyweight: [{ d: '2026-05-31', ins }] }
  const measured = hour => massAt(S, { start: new Date(2026, 4, 31, hour).getTime() })
  expect(measured(11)).toBe(79)
  expect(measured(13)).toBe(80)
  ins.push({ id: 't', at: '12:00', w: 81, t: 4 })
  expect(measured(13)).toBe(80)
  ins[2].t = 6
  expect(measured(13)).toBe(81)
})
