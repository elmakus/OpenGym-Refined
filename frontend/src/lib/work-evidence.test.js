import { expect, it } from 'vitest'
import { EXALIAS } from './exercises-data.js'
import { exerciseKey, repBounds, resistanceOf, massAt, ordinaryWork, actual, priorWork, compatible } from './work-evidence.ts'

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
  const partial = { sides: { L: row, R: { ...row, done: false } } }
  const sets = [{ warmup: true }, { done: false }, { type: 'dropset' }, partial, { ...row, workIndex: 4 }]
  expect(ordinaryWork(sets)).toEqual([sets[1], partial, , , sets[4]])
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
  expect(prior).toHaveLength(1)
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

import { buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'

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
  S.active.entries[0].sets.shift()
  const saved = saveWorkoutEdit(S)
  expect(saved).toMatchObject({ exposureStart: start, completedAt: start + 5000, mass: null })
  expect(actual(ordinaryWork(saved.entries[0].sets)[0])).toBeNull()
})
