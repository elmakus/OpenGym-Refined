import { expect, it } from 'vitest'
import { compatibleLast } from './adp.ts'
import { setTrendsFor } from './set-trend.js'
import { syncSideAggregate } from './workout-model.ts'

const t = Date.parse('2026-12-24T12:00:00Z')
const stamp = { sets: 2, repsMin: 10, reps: 15, policy: 'adp', first: false, resistance: 'external' }
const row = (w, r, workIndex) => ({ w, r, workIndex, done: true })
const current = { id: '0595', target: {}, planned: stamp, sets: [] }
const one = (entry = current, sets = [row(37.5, 15, 0)], patch = {}) => ({
  d: '2026-12-24', end: t - 10, routineIds: ['other'], entries: [{ ...entry, sets }], ...patch,
})
const read = (workouts, entry = current, state = {}) => compatibleLast({
  unit: 'kg', workouts, active: { id: 'current', start: t + 200, exposureStart: t }, ...state,
}, entry)

it('reads the newest eligible completed exposure, not array order, routine, gym or set count', () => {
  const match = one({ ...current, id: 'merged', planned: { ...stamp, sets: 3 } }, undefined, {
    completedAt: t - 1, end: t + 100, gym: { name: 'other' },
  })
  const variants = [
    { planned: { ...stamp, repsMin: 8 } }, { planned: { ...stamp, first: true } },
    { planned: { ...stamp, policy: 'linear' } }, { planned: { ...stamp, resistance: 'assisted' } },
    { target: { side: true } }, { target: { mode: 'time' } }, { noProg: true }, { deload: true },
    { override: true }, { sessionTarget: true },
  ].map(p => one({ ...current, ...p }, [row(99, 10, 0)], { completedAt: t - 0.5 }))
  const invalid = [
    { id: 'current' }, { completedAt: t }, { completedAt: t + 1 },
    { end: undefined }, { lighter: true }, { excludeFromProgression: true },
  ].map(p => one(current, [row(99, 10, 0)], { end: t - 0.5, ...p }))
  expect(read([match, ...variants, ...invalid, one(current, [row(30, 15, 0)])], current,
    { exMerged: { merged: { into: '0595' } } })).toEqual({
    d: match.d, sets: [row(37.5, 15, 0)], planned: match.entries[0].planned, target: {}, rid: 'other',
  })
  expect(read([...variants, ...invalid])).toBeNull()
})

it('requires a valid first ordinal, and projects completed ordinary rows without inventing skipped sets', () => {
  const invalid = [{ ...row(30, 15, 0), done: false }, row(null, 15, 0), row(30, 0, 0), row(30, 15, 1)]
  for (const first of invalid) expect(read([one(current, [first, row(40, 15, 2)])])).toBeNull()
  const a = row(0, 15, 0), b = row(37.5, 13, 3)
  const sets = [{ ...row(10, 10), warmup: true }, a, { ...row(20, 10, 1), type: 'dropset' },
    { ...row(35, 10, 2), done: false }, b]
  expect(read([one(current, sets)]).sets).toEqual([a, b])
})

it('preserves actual side reps and later unequal completed loads, never a partial or fabricated first pair', () => {
  const side = { ...current, target: { side: true }, planned: { ...stamp, repsMin: 20, reps: 30 } }
  const pair = (i, L, R) => syncSideAggregate({ workIndex: i, sides: { L, R } })
  const a = pair(0, row(37.5, 15), row(37.5, 13))
  const b = pair(1, row(37.5, 11), row(35, 10))
  const partial = pair(2, row(35, 8), { ...row(35, 8), done: false })
  for (const invalid of [b, partial]) expect(read([one(side, [{ ...invalid, workIndex: 0 }, { ...a, workIndex: 1 }])], side)).toBeNull()
  expect(read([one(side, [a, b, partial])], side).sets).toEqual([a, b])
})

it('compares in today’s dumbbell meaning once, leaving recorded facts intact', () => {
  const today = { ...current, id: '0289', target: { dbLoad: 'each' }, sets: [row(12, 12, 0)] }
  const prev = { ...today, target: { dbLoad: 'total' } }
  const total = one(prev, [row(20, 12, 0)])
  const history = [total, one({ ...today, target: { dbLoad: 'as' } }, [row(99, 12, 0)], { end: t - 1 })]
  const last = read(history, today)
  expect(last.target.dbLoad).toBe('each')
  expect(last.sets[0].w).toBe(10)
  expect(setTrendsFor(today, last, { workOrdinals: true })[0]).toMatchObject({ dir: 1, delta: 2 })
  expect(total.entries[0].sets[0].w).toBe(20)
})
