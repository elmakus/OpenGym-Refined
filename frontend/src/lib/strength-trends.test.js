import { afterEach, expect, it } from 'vitest'
import { strengthTrends, trendFrom, trendDirection } from './strength-trends.ts'
import { primaryMuscle } from './muscles.ts'
import { fractionAt } from './nuzzo.ts'
import { EXALIAS } from './exercises-data.js'
import { registerCustom } from './exercises.ts'
import { freeSwapConfig } from './swap-plan.ts'

const today = '2026-03-31'
const row = (w, r = 8) => ({ w, r, done: true })
const lift = (w, id = '2330', more) => ({ id, sets: [row(w)], ...more })
const workout = (d, entries, more) => ({ id: d, d, start: Date.parse(d + 'T12:00:00'), entries, ...more })
const days = weights => weights.map((w, i) => workout('2026-03-0' + (i + 1), [lift(w, '2330', { rid: 'r' + i })]))
const trend = (workouts, months = 3) => strengthTrends({ workouts }, months, today)[0]?.exercises[0]
afterEach(() => registerCustom([]))

it('clamps calendar months through leap day and includes both endpoints, never tomorrow', () => {
  expect(trendFrom(today, 1)).toBe('2026-02-28')
  expect(trendFrom('2024-03-31', 1)).toBe('2024-02-29')
  expect(trendFrom('2024-02-29', 12)).toBe('2023-02-28')
  expect(trendFrom('2026-02-28', 24)).toBe('2024-02-28')
  expect(trendFrom('2026-01-31', 3)).toBe('2025-10-31')
  const ws = ['2025-12-30', '2025-12-31', today, '2026-04-01'].map(d => workout(d, [lift(40)]))
  expect(trend(ws).observed).toBe(2)
  expect(trend(ws, 0).observed).toBe(3)
  expect(trend(ws, 1).observed).toBe(1)
})

it('uses the first valid ordinary set, one point per workout, and no age or reserve subtraction', () => {
  const alias = Object.keys(EXALIAS)[0]
  const e = lift(20, alias, { override: true, planned: { resistance: 'external' }, sets: [
    { ...row(200), warmup: true }, { ...row(90), done: false }, row(0), row(null), row(40, 999), row(40, 0), row(50), row(120),
  ] })
  const w = workout('2026-01-01', [e, { ...e, id: EXALIAS[alias] }])
  const t = trend([w])
  expect(t.observed).toBe(1)
  expect(t.points).toEqual([{ d: w.d, index: 50 / fractionAt(EXALIAS[alias], 10) }])
})

it('sorts the pool before disjoint two- or three-sample medians, and classifies before rounding', () => {
  expect(trend(days([90, 100, 120])).change).toBeNull()
  for (const weights of [[90, 110, 120, 140], [90, 110, 400, 120, 140], [60, 100, 140, 110, 130, 160]]) {
    const t = trend(days(weights).reverse())
    expect(t.change).toBeCloseTo(30)
    expect(t.points.at(0).d).toBe('2026-03-01')
    expect(t.points.at(-1).d).toBe('2026-03-0' + weights.length)
  }
  for (const [n, dir] of [[-2, 'falling'], [-1.999, 'stable'], [1.999, 'stable'], [2, 'rising']]) expect(trendDirection(n)).toBe(dir)
})

it.each([[51, 28, 'rising'], [49, 35, 'falling'], [50.99999, 28, 'stable'], [49.00001, 35, 'stable']])(
  'classifies a change from 50 to %s through the actual index calculation', (weight, reps, expected) => {
    const ws = days([50, 50, weight, weight])
    ws.forEach(w => { w.entries[0].sets[0].r = reps })
    expect(trendDirection(trend(ws).change)).toBe(expected)
  },
)

it.each([
  [74.2, 72.6, 74.3, 72.668, 'rising'],
  [86.3, 85.25, 86.4, 85.371, 'falling'],
  [74.2, 72.6, 74.3, 72.669, 'stable'],
])('classifies assistance near body weight from %s − %s to %s − %s as %s', (before, from, after, to, direction) => {
  const ws = [from, from, to, to].map((w, i) =>
    workout('2026-03-0' + (i + 1), [lift(w, '0017')], { mass: i < 2 ? before : after }))
  expect(trendDirection(trend(ws).change)).toBe(direction)
})

it('uses the latest comparable shape, and averages the indices of two completed equal-load limbs', () => {
  const pair = (l, r) => ({ sides: { L: l, R: r } })
  const side = (...sets) => lift(0, '2330', { target: { side: true }, sets })
  const ws = days([60, 65, 70, 70])
  ws.push(workout('2026-03-06', [side(pair(row(30, 10), { done: false }))]))
  ws.push(workout('2026-03-07', [side(pair(row(30), row(20)), pair(row(30, 5), row(30, 15)))]))
  const t = trend(ws)
  expect(t.observed).toBe(6)
  expect(t.points).toHaveLength(1)
  expect(t.points[0].index).toBeCloseTo((30 / fractionAt(t.id, 7) + 30 / fractionAt(t.id, 17)) / 2)
  expect(t.change).toBeNull()
})

it('keeps the one-bell 1663 swap in both trend windows without guessing a two-bell load', () => {
  const id = '1663'
  const slot = { id, side: true, sets: 1, repsMin: 16, reps: 24, dbLoad: 'each' }
  const swap = freeSwapConfig(slot, id, {})
  expect(swap.side).toBe(true)
  expect(swap.dbLoad).toBeUndefined()
  const ws = [8, 9, 9, 10, 11, 11].map((r, i) => workout('2026-03-0' + (i + 1), [
    { id, target: i === 4 ? swap : slot, sets: [{ ...row(10, 2 * r), sides: { L: row(10, r), R: row(10, r) } }] },
  ]))
  const original = structuredClone(ws)
  for (const [n, pct] of [[5, '5.2'], [6, '5.3']]) {
    const result = trend(ws.slice(0, n))
    expect(result.points).toHaveLength(n)
    expect(result.change.toFixed(1)).toBe(pct)
  }
  expect(ws).toEqual(original)
  const bench = [lift(20, '0289', { target: { dbLoad: 'each' } }), lift(20, '0289')]
  expect(trend(bench.map((e, i) => workout(ws[i].d, [e]))).points).toHaveLength(1)
})

it('records a rise when the average reps stay at ten but the limb indices diverge', () => {
  const ws = days([30, 30, 30, 30])
  ws.forEach(({ entries: [e] }, i) => {
    e.target = { side: true }
    e.sets = [{ ...row(30, 20), sides: { L: row(30, i < 2 ? 10 : 5), R: row(30, i < 2 ? 10 : 15) } }]
  })
  expect(trend(ws).change).toBeCloseTo(2.37883959, 7)
})

it.each([[73.8, 73.79, 2, 'rising'], [73.79, 73.78, 100 / 51, 'stable']])(
  'uses the frozen mass of 74.3 with help %s to %s at the inclusive threshold', (from, to, percent, direction) => {
    const workouts = [from, from, to, to].map((w, i) => workout('2026-03-0' + (i + 1), [lift(w, '0017')], { mass: 74.3 }))
    const { change } = strengthTrends({ workouts, bodyweight: [{ d: '2026-03-01', w: 90 }] }, 3, today)[0].exercises[0]
    expect(change).toBeCloseTo(percent, 10)
    expect(trendDirection(change)).toBe(direction)
  },
)

it('keeps excluded, timed, unsupported, invalid mass and true deload days out of the indices', () => {
  const e = lift(30, '0017')
  const ws = [workout('2026-03-01', [e], { mass: 90 }), workout('2026-03-02', [e], { mass: null }),
    workout('2026-03-08', [{ ...e, override: true }], { mass: 90 }),
    workout('2026-03-03', [e], { mass: 30 }), workout('2026-03-04', [e], { bw: 100, excludeFromProgression: true }),
    ...[{ noProg: true }, { deload: true }, { target: { mode: 'time' } }].map((x, i) => workout('2026-03-0' + (i + 5), [{ ...e, ...x }], { mass: 100 }))]
  const t = trend(ws)
  expect(t.observed).toBe(8)
  expect(t.points).toEqual(['2026-03-01', '2026-03-08'].map(d => ({ d, index: 60 / fractionAt(e.id, 10) })))
  expect(trend([workout(today, [lift(20, '1755')], { mass: 90 })]).points).toEqual([])
  expect(trend([workout(today, [lift(0, '0652')], { mass: 90 })]).points[0].index).toBeCloseTo(90 / fractionAt('0652', 10))
})

it('aggregates once per canonical exercise with equal weight, never credits secondary or fallback muscle metadata', () => {
  registerCustom([
    { id: 'a', n: 'A', tg: 'chest', primaries: ['abs', 'chest'], eq: 'dumbbell' },
    { id: 'b', n: 'B', tg: 'pectorals', eq: 'cable' },
    { id: 'c', n: 'C', tg: 'abs', eq: 'cable' },
    { id: 'd', n: 'D', sm: ['abs'], bp: 'chest', eq: 'cable' },
    { id: 'e', n: 'E', bp: 'chest', eq: 'cable' },
  ])
  const S = { workouts: days([10, 10, 10, 11, 11, 11]).map((w, i) => ({ ...w, entries: [
    lift(i < 3 ? 20 : 11, 'a', { target: { dbLoad: i < 3 ? 'total' : 'each' } }),
    ...(i < 4 ? [lift(i < 2 ? 20 : 26, 'b')] : []),
    ...['c','d','e'].map(id => lift(20 + i, id)),
  ] })) }
  const before = structuredClone(S)
  const groups = strengthTrends(S, 3, today)
  const group = m => groups.find(g => g.muscle === m)
  expect(group('chest').exercises).toHaveLength(2)
  expect(group('chest').change).toBeCloseTo(20)
  expect(group('abs').change).toBeNull()
  expect(group(null).exercises).toHaveLength(2)
  expect(group(null).change).toBeNull()
  expect(S).toEqual(before)
})

it('uses only a stated primary and prefers the selected target when it belongs to that list', () => {
  expect(primaryMuscle({ tg: 'chest', primaries: ['abs', 'pectorals'] })).toBe('chest')
  expect(primaryMuscle({ tg: 'chest', primaries: ['unknown', 'abs', 'calves'] })).toBe('abs')
  expect(primaryMuscle({ muscleSnapshot: { primaryMuscles: ['?', 'abs'] } })).toBe('abs')
  expect(primaryMuscle({ tg: 'pectorals' })).toBe('chest')
  expect(primaryMuscle({ primaries: ['unknown'], secondaries: ['abs'], bp: 'chest' })).toBeNull()
})

it('uses the latest eligible shape even if it is incomplete and explains omitted samples', () => {
  const ws = days([50, 50, 51, 51])
  ws.push(workout('2026-03-05', [lift(20, '2330', { target: { side: true },
    sets: [{ sides: { L: row(20), R: { done: false } } }] })]))
  ws.push(workout(today, [lift(53, '2330', { deload: true })]))
  expect(trend(ws)).toMatchObject({ observed: 6, change: null, points: [], reasons: ['shape', 'incomplete', 'excluded'] })
  const reason = (e, mass) => trend([workout(today, [e], { mass })]).reasons
  expect(reason(lift(30, '0017'), null)).toEqual(['mass'])
  expect(reason(lift(30, '1755'), 90)).toEqual(['resistance'])
  expect(reason(lift(0))).toEqual(['resistance'])
  expect(reason(lift(30, '2330', { sets: [row(30, 99)] }))).toEqual(['range'])
  expect(reason(lift(30, '2330', { sets: [row(30, 99), row(40)] }))).toEqual([])
})

it('gives exercise changes of 2% and 6% equal weight despite unequal frequencies', () => {
  registerCustom(['a','b'].map(id => ({ id, n: id, tg: 'abs', eq: 'cable' })))
  const workouts = days([50,50,50,53,53,53]).map((w, i) => ({ ...w, entries: [
    lift(i < 3 ? 50 : 53, 'b'), ...(i < 4 ? [lift(i < 2 ? 50 : 51, 'a')] : []),
  ] }))
  expect(strengthTrends({ workouts }, 3, today)[0].change).toBeCloseTo(4)
})
