import { expect, it } from 'vitest'
import { capacityAt, fractionAt, forecast, initialLoad } from './nuzzo.ts'
import { priorWork } from './work-evidence.ts'

const curves = [
  ['2330', [87.79, 72.75, 60.48, 50.50, 42.37, 35.75, 30.37, 25.99, 22.43, 19.53, 17.11, 14.80, 12.37, 9.75, 7.15, 4.94, 3.28, 1]],
  ['0025', [127.49, 100.02, 78.88, 62.62, 50.10, 40.45, 33.01, 27.25, 22.79, 19.34, 16.59, 14.08, 11.51, 8.82, 6.23, 4.11, 2.59, 1]],
  ['0739', [100.30, 87.62, 76.41, 66.47, 57.67, 49.87, 42.96, 36.86, 31.47, 26.74, 22.59, 18.96, 15.79, 13.05, 10.69, 8.69, 7.04, 1]],
]

it.each(curves)('interpolates and inverts every approved point on %s without extrapolation', (id, values) => {
  values.forEach((r, i) => {
    const p = (15 + i * 5) / 100
    expect(capacityAt(id, p)).toBeCloseTo(r, 10)
    expect(fractionAt(id, r)).toBeCloseTo(p, 10)
    if (i) expect(capacityAt(id, fractionAt(id, (r + values[i - 1]) / 2))).toBeCloseTo((r + values[i - 1]) / 2, 10)
  })
  for (const p of [0.14999, 1.00001, NaN]) expect(capacityAt(id, p)).toBeNull()
  for (const r of [0.99, values[0] + 0.01, NaN]) expect(fractionAt(id, r)).toBeNull()
})

const day = 86400000, start = 100 * day
const active = { start: start + day, exposureStart: start, mass: 90 }
const entry = { id: '2330' }
const row = (r, w = 60) => ({ w, r, done: true })
const workout = (sets, e = entry, ms = 1) => {
  let workIndex = 0
  const rows = sets.map(s => s.warmup ? s : { ...s, workIndex: workIndex++ })
  return { entries: [{ ...e, sets: rows }], completedAt: start - ms, mass: 90 }
}
const state = (...reps) => ({ active, workouts: reps.map((r, i) => workout([row(r)], entry, i + 1)) })

it('forecasts from up to three actual capacities, subtracts two once and ignores effort', () => {
  expect(forecast(state(12), entry, 0, 60)).toBe(12)
  expect(forecast(state(12, 12), entry, 0, 60)).toBe(12)
  expect(forecast(state(15), entry, 0, 65)).toBe(12)
  expect(forecast(state(13, 14, 15, 8), entry, 0, 65)).toBe(11)
  expect(forecast(state(0), entry, 0, 60)).toBeNull()
  expect(forecast(state(99, 100, 115, 12), entry, 0, 65)).toBeNull()
  expect(forecast(state(100), entry, 0, 60)).toBe(100)
  expect(forecast(state(3), entry, 0, 100)).toBeNull()
})

it('pools routines but keeps original times, work ordinals, exclusions and corresponding side', () => {
  const e = { id: '2330', target: { side: true } }
  const pair = { sides: { L: row(6), R: row(11) } }
  const S = { active, workouts: [
    workout([pair], e, 42 * day + 1), workout([pair], e, -1), workout([pair], { ...e, deload: true }),
    workout([{ warmup: true, ...pair }, { done: false }, pair], { ...e, rid: 'other' }, 42 * day),
  ] }
  expect(forecast(S, e, 0, 60, 'L')).toBeNull()
  expect(forecast(S, e, 1, 60, 'L')).toBe(6)
  expect(forecast(S, e, 1, 60, 'R')).toBe(11)
  expect(forecast(S, entry, 1, 60)).toBeNull()
})

it('uses only known comparable effective resistance and unweighted actual reps', () => {
  const e = { id: '0017' }, bw = { id: '0652' }
  const S = { active, workouts: [workout([row(12, 30)], e), workout([row(9, 0)], bw)] }
  expect(forecast(S, e, 0, 25)).toBe(9)
  expect(forecast(S, e, 0, null)).toBeNull()
  expect(forecast({ ...S, active: { ...active, mass: null } }, e, 0, 25)).toBeNull()
  expect(forecast(S, bw, 0, 0)).toBe(9)
})

it('inverts a fractional midpoint with one observation, with no extrapolation', () => {
  const S = state(15)
  const prior = priorWork(S, entry, start)
  expect(initialLoad(S, entry, prior, 9.5)).toBeCloseTo(60 * fractionAt(entry.id, 11.5) / fractionAt(entry.id, 17), 10)
  expect(initialLoad(S, entry, prior, 100)).toBeNull()
})

it('uses factual overrides, excludes this workout and never invents a planned ordinal', () => {
  const S = state(12)
  S.workouts[0].entries[0].override = true
  expect(forecast(S, entry, 0, 60)).toBe(12)
  S.active = { ...active, id: 'same' }
  S.workouts[0].id = 'same'
  expect(forecast(S, entry, 0, 60)).toBeNull()
  S.workouts[0].id = 'prior'
  delete S.workouts[0].entries[0].sets[0].workIndex
  expect(forecast(S, entry, 0, 60)).toBeNull()
})
