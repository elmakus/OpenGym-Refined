import { expect, it } from 'vitest'
import { capacityAt, fractionAt, forecast, initialLoad } from './nuzzo.ts'
import { priorWork } from './work-evidence.ts'
import { repStepValue } from './live-logging.ts'
import { exerciseCopy } from './exercise-copy.ts'
import { EXIDX, registerCustom } from './exercises.ts'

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
  expect(forecast(state(11, 12), entry, 0, 65)).toBe(8)
  expect(forecast(state(0), entry, 0, 60)).toBeNull()
  expect(forecast(state(99, 100, 115, 12), entry, 0, 65)).toBeNull()
  expect(forecast(state(100), entry, 0, 60)).toBe(100)
  expect(forecast(state(3), entry, 0, 100)).toBeNull()
})

it('uses the seed without reaching past three unconvertible observations', () => {
  const S = { ...state(2, 2, 2, 15), hideSuggestedReps: true }
  const e = { ...entry, sets: [{ r: 8, w: 65 }] }
  expect(repStepValue(S, e, 0, -1)).toEqual([8, 'revealed'])
  e.sets[0].w = 60
  expect(repStepValue(S, e, 0, 1)).toEqual([2, 'revealed'])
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

it.each([
  ['0017', 'Podciąganie ze wspomaganiem', 35, 11, 30, 7],
  ['1755', 'Weighted tricep dips', 10, 9, 5, null],
  ['0760', 'Wyciskanie nogami', 75, 12, 60, 23],
  ['0760', 'Wyciskanie nogami', 75, 12, 97.5, null],
  ['0770', 'Przysiad', 75, 12, 60, 19],
])('forecasts a personal copy of $0 from its own history and the original model at $4 kg', (id, name, before, reps, w, expected) => {
  const copy = exerciseCopy({}, EXIDX[id], name)
  const e = { id: copy.id, sets: [{ w, r: 10 }] }
  const prior = id => ({ ...workout([row(reps, before)], { id }), mass: 80 })
  const S = { active: { start, mass: 80 }, workouts: [prior(id)], hideSuggestedReps: true }
  registerCustom([copy])
  try {
    expect(forecast(S, { id }, 0, w)).toBe(expected)
    expect(forecast(S, e, 0, w)).toBeNull()
    S.workouts = [prior(copy.id)]
    expect(forecast(S, e, 0, w)).toBe(expected)
    expect(repStepValue(S, e, 0, 1)).toEqual([expected ?? 10, 'revealed'])
    if (id === '0760') {
      registerCustom([{ ...copy, tg: 'quadriceps' }])
      expect(forecast(S, e, 0, w)).toBe(expected)
      registerCustom([{ ...copy, eq: 'cable' }])
      expect(forecast(S, e, 0, w)).toBe(w === 60 ? 19 : 2)
    }
    if (id === '0017') {
      expect(forecast({ ...S, active: { start, mass: null } }, e, 0, w)).toBeNull()
      registerCustom([{ ...copy, eq: 'cable' }])
      expect(forecast(S, e, 0, w)).toBe(16)
    }
  } finally {
    registerCustom([])
  }
})

it('inverts a fractional midpoint with one observation, with no extrapolation', () => {
  const S = state(15)
  const prior = priorWork(S, entry, start)
  const load = initialLoad(S, entry, prior, 9.5)
  expect(load).toBeGreaterThan(70.50)
  expect(load).toBeLessThan(70.51)
  expect(load).toBeCloseTo(60 * (0.75 + 0.05 * 0.87 / 2.62) / (0.65 + 0.05 * 0.11 / 2.31), 10)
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

it('uses canonical bench and leg curves only for the supported lifts', () => {
  for (const id of ['0025', '3310', '6813']) expect(capacityAt(id, 0.8)).toBe(8.82)
  for (const id of ['0739', '0760', '1463']) expect(capacityAt(id, 0.8)).toBe(13.05)
  for (const id of ['1385', '1391', '1392', '2330']) expect(capacityAt(id, 0.8)).toBe(9.75)
})

it('reveals the flat barbell bench forecast at 60 kg after 80 kg × 12', () => {
  const bench = { id: '3310', sets: [{ w: 60, r: 10 }] }
  const S = { active, hideSuggestedReps: true, workouts: [workout([row(12, 80)], bench)] }
  expect(repStepValue(S, bench, 0, 1)).toEqual([23, 'revealed'])
})

it('rounds an exact half only at final reveal and preserves a lower value', () => {
  const leg = { id: '0739' }
  const S = { active, workouts: [1, 2].map(ms => workout([row(5, 82)], leg, ms)) }
  expect(forecast(S, leg, 0, 84.5)).toBe(2)
  expect(forecast(S, leg, 0, 84.51)).toBe(1)
  S.workouts = [workout([row(3, 116.8)], leg)]
  expect(forecast(S, leg, 0, 118.3)).toBe(2)
  expect(forecast(S, leg, 0, 118.31)).toBe(1)
})

it('includes conversions exactly at the 15% and 100% endpoints but never extrapolates', () => {
  const bench = { id: '0025' }
  const S = { active, workouts: [workout([row(5, 103)], bench)] }
  expect(forecast(S, bench, 0, 18.5)).toBe(125)
  expect(forecast(S, bench, 0, 18.49)).toBeNull()
  // At 21 the first observation supplies capacity 1. With capacity 13 the estimate is 5.
  S.workouts = [workout([row(15, 13.7)]), workout([row(11, 21)], entry, 2)]
  expect(forecast(S, entry, 0, 21)).toBe(5)
  expect(forecast(S, entry, 0, 21.01)).toBe(11)
})

it('keeps decimal assistance on the same effective load and on the curve boundary', () => {
  const e = { id: '0017' }
  const S = { active: { start, mass: 78.6 }, workouts: [{ ...workout([row(86, 18.5)], e), mass: 78.5 }] }
  expect(forecast(S, e, 0, 18.6)).toBe(86)
  expect(forecast(S, e, 0, 18.61)).toBeNull()
  S.active.mass = 80
  S.workouts = [{ ...workout([row(1, 69.1)], e), mass: 80 }]
  expect(forecast(S, e, 0, 78.29)).toBe(86)
  expect(forecast(S, e, 0, 78.30)).toBeNull()
  // 4.36 to 4.41 effective resistance yields exactly half a rep.
  S.active.mass = 129.2
  S.workouts = [{ ...workout([row(1, 124.84)], e), mass: 129.2 }]
  expect(forecast(S, e, 0, 124.79)).toBe(1)
  expect(forecast(S, e, 0, 124.78)).toBeNull()
})

it('uses canonical aliases and comparable bell meanings across routines', () => {
  const bw = { id: '0001', planned: { resistance: 'unweighted' } }
  const each = { id: '0289', target: { dbLoad: 'each' } }
  const S = { active, workouts: [workout([row(9, 0)], { ...bw, id: '2476' }),
    workout([row(10, 30)], { ...each, target: { dbLoad: 'total' } })] }
  expect(forecast(S, bw, 0, 0)).toBe(9)
  expect(forecast(S, each, 0, 15)).toBe(10)
  expect(forecast(S, { id: each.id }, 0, 30)).toBeNull()
})
