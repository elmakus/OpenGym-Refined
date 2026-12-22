import { expect, it } from 'vitest'
import { t } from './i18n-core.ts'
import { progressionGuidance } from './progression-copy.js'
import { cleanWeights, withStack, stackOf, parseWeightList, stackFromStep, stackCountTo, rowsOnOwned } from './dumbbells.ts'
import { loadChoices, rowLoad, inventoryFor, dropGrid } from './plates.ts'
import { buildCompletedWorkout } from './finish-workout.ts'
import { finishCompare } from './finish-compare.js'
import { changeSet, toggleLogged, completion } from './live-logging.ts'

const a = { id: '0017' }
const cfg = { id: '2330', inc: 2.5 }
const stack = (weights, id = a.id) => ({ stackWeights: withStack({}, id, weights) })

it('accepts explicit help zero only, preserves physical list and filters by frozen mass', () => {
  expect(cleanWeights([false, '', null, true, ' ', -1, NaN, Infinity, undefined, 0, '5'], true)).toEqual([0, 5])
  expect(cleanWeights([0.0001], true)).toEqual([])
  expect(stackFromStep(NaN, 5, 3, true)).toEqual([])
  expect(parseWeightList('0; 2,5; -2; 0  6', true, true)).toEqual([0, 2.5, 6])
  expect(stackFromStep(0, 5, stackCountTo(0, 5, 15, true), true)).toEqual([0, 5, 10, 15])
  const S = stack([0, 5, 10, 25, 75, 80, 100])
  const c = loadChoices(S, a, 80)
  expect(c.list).toEqual([0, 5, 10, 25, 75])
  expect(c.valid(0)).toBe(true)
  expect(c.valid(null)).toBe(false)
  expect(c.valid(80)).toBe(false)
  expect(c.step(10, 1)).toBe(25)
  expect(c.step(10, -1)).toBe(5)
  expect(c.step(null, 1)).toBe(0)
  expect(stackOf(S, a.id)).toEqual([0, 5, 10, 25, 75, 80, 100])
  const none = loadChoices(stack([80, 85]), a, 80)
  expect(none.list).toEqual([])
  expect(none.nearest(45)).toBeNull()
  expect(none.valid(0)).toBe(false)
})

it('enforces irregular loads independently of prescription direction', () => {
  const regular = loadChoices(stack(stackFromStep(5, 5, 20, true)), a)
  expect(regular.list.at(-1)).toBe(100)
  expect([regular.step(15, -1), regular.step(15, 1)]).toEqual([10, 20])
  expect(regular.valid(12.5) || regular.valid(0)).toBe(false)
  const c = loadChoices(stack([5, 10, 15, 20, 30, 80]), a, 80)
  expect(c.step(15, -1)).toBe(10)
  expect(c.step(15, 1)).toBe(20)
  expect(c.valid(12.5)).toBe(false)
  expect(c.valid(0)).toBe(false)
  expect(c.nearest(25, 15, 1)).toBe(20)
  expect(c.nearest(12.5, 20, -1)).toBe(15)
  expect(c.nearest(11, 10, 1)).toBe(15)
  expect(c.nearest(0, 5, -1)).toBe(5)
  expect(c.conservative(26)).toBe(30)
  expect(c.conservative(35)).toBeNull()
  const ordinary = loadChoices(stack([25, 40], cfg.id), cfg)
  expect(ordinary.conservative(20)).toBeNull()
  expect(ordinary.nearest(20)).toBe(25)
})

it('uses configured plates only and matches rowLoad on odd inventories with non-greedy fits', () => {
  const id = '0025'
  expect(loadChoices({}, { id }).list).toBeNull()
  for (const kind of ['pairs', 'single']) {
    const S = { plates: { kg: { 4: 1, 3: 2, 0.25: 1 } }, barWeights: { [id]: 12.5 }, loadKind: { [id]: { kind } } }
    const choices = loadChoices(S, { id })
    for (let w = 12.5; w < 35; w += 0.25) {
      expect(choices.valid(w)).toBe(rowLoad(kind, w, 12.5, inventoryFor(S)).missing === 0)
    }
    expect(choices.list[0]).toBe(12.5)
    expect(choices.step(12.5, 1)).toBe(kind === 'pairs' ? 13 : 12.75)
    expect(choices.valid(24.5)).toBe(true)
  }
})

it('keeps bell units, manual blanks and completed sides intact, and retains native unconfigured increments', () => {
  const S = { dumbbells: { kg: { weights: [5, 7.5, 10] } } }
  for (const dbLoad of ['each', 'total']) {
    expect(loadChoices(S, { id: '0289', dbLoad }).list).toEqual(dbLoad === 'each' ? [5, 7.5, 10] : [10, 15, 20])
  }
  const half = { w: 4, sides: { L: { done: true, w: 4 }, R: { w: 4 } } }
  expect(rowsOnOwned([{ w: null }, half], [5, 10])).toEqual([{ w: null }, half])
  const native = loadChoices({}, cfg)
  expect(native.valid(32)).toBe(true)
  expect(native.step(32, 1)).toBe(34.5)
  expect(native.nearest(53.75, 50, 1)).toBe(52.5)
  expect(native.nearest(110, 50, 1)).toBe(110)
  expect(loadChoices({}, a, 80).step(79, 1)).toBe(79)
})

it('compares actual native steps after snapping and prefers the smaller move on ties', () => {
  const help = loadChoices({}, { ...a, inc: 5 }, 80)
  for (const w of [75, 75.1, 75.2]) expect(help.nearest(76, w, 1)).toBe(w)
  expect(help.nearest(80, 60, 1)).toBe(75)
  expect(loadChoices({}, { ...a, inc: 2.5 }, 77).nearest(76.312, 78.2, -1)).toBe(75.7)
  const native = loadChoices({}, { ...cfg, inc: 1 })
  // 38.12 → 37.1 → 36 → 35
  expect(native.nearest(36.55, 38.12, -1)).toBe(37.1)
  expect(native.nearest(35.5, 38.12, -1)).toBe(36)
  const added = loadChoices({}, { id: '0841', inc: 2.5 })
  expect(added.nearest(0.25, 3, -1)).toBe(0.5)
  expect(added.nearest(0.24, 3, -1)).toBe(0)
})

import { buildSessionEntries } from './session-start.js'
import { liveReramp } from './history/warmups.ts'
import { weightLadder } from './live-adjust.js'

it.each([
  ['2330', stack([25, 30], '2330'), 25],
  ['0025', { plates: { kg: { 5: 1, 3: 1 } } }, 26],
  ['0289', { dumbbells: { kg: { weights: [25, 30] } } }, 25],
  ['0739', stack([25, 30], '0739'), 25],
])('applies the first inventory to a new opening for %s without changing completed history', (id, stock, expected) => {
  const r = { id: 'r', ex: [{ id, sets: 2, repsMin: 8, reps: 12, prog: 'adp', ...(id === '0289' ? { dbLoad: 'each' } : {}) }] }
  const start = Date.UTC(2026, 9, 10, 12)
  const S = { unit: 'kg', workouts: [], active: { start, exposureStart: start, id: 'before', routineId: r.id } }
  S.active.entries = buildSessionEntries(S, r)
  const [e] = S.active.entries
  expect(e.sets[0].w).toBeNull()
  expect(changeSet(S, e, 0, 'w', 27)).toBe(true)
  changeSet(S, e, 0, 'r', 10)
  expect(toggleLogged(S, e, 0)).toBe(true)
  S.workouts.push(buildCompletedWorkout(S.active, { end: start + 60000 }))
  const saved = JSON.stringify(S.workouts)
  const next = { ...S, ...stock, active: { id: 'after', start: start + 86400000, routineId: r.id } }
  const [current] = buildSessionEntries(next, r)
  expect(current.sets.map(s => s.w)).toEqual([expected, expected])
  expect(current.sets[0].sides).toBeUndefined()
  expect(changeSet(next, current, 0, 'w', 27)).toBe(false)
  expect(S.workouts[0].entries[0].sets[0]).toMatchObject({ w: 27, r: 10 })
  expect(JSON.stringify(S.workouts)).toBe(saved)
})

it('keeps the native prescription and opening rows on the same legal plate load', () => {
  const S = { unit: 'kg', workouts: [], plates: { kg: { 10: 2, 5: 2, 2.5: 2 } } }
  const cfg = { id: '0025', sets: 3, reps: 5, weight: 77.5 }
  const [e] = buildSessionEntries(S, { id: 'r', prog: 'off', ex: [cfg] })
  expect(e.sets.map(row => row.w)).toEqual([75, 75, 75])
  expect(e.target.weight).toBe(75)
  expect(cfg.weight).toBe(77.5)
})

it.each([{ warmupSets: 1 }, { warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }])('rounds the 9.995 kg warmup target before checking stock (%j)', ramp => {
  const id = '2330'
  const S = { ...stack([5, 10, 19.98, 19.99], id), unit: 'kg', workouts: [], active: { start: 1000 } }
  const [e] = buildSessionEntries(S, { id: 'r', ex: [{ id, sets: 1, reps: 12, prog: 'adp', ...ramp }] })
  expect(changeSet(S, e, e.sets.length - 1, 'w', 19.98)).toBe(true)
  expect(e.sets.map(s => s.w)).toEqual([5, 19.98])
  expect(changeSet(S, e, 1, 'w', 19.99)).toBe(true)
  expect(e.sets.map(s => s.w)).toEqual([10, 19.99])
})

it.each(['triple', 'steady', 'double', 'linear', 'greyskull', 'density'])(
  'describes the actual available assistance step for %s', prog => {
    const next = (w, stock = stack(stackFromStep(5, 5, 20, true)), r = 10) => {
      const ex = { ...a, prog, sets: 1, setsMax: 1, repsMin: 8, reps: 10, inc: 5, restSec: 60, restMin: 60 }
      const routine = { id: 'r', ex: [ex] }
      const target = { ...ex, weight: w, rowReps: [10] }
      const entries = [{ id: ex.id, target, sets: [{ w, r, done: true }] }]
      const workouts = [{ d: '2026-01-01', routineId: 'r', entries }]
      const before = JSON.stringify(workouts)
      const [e] = buildSessionEntries({ ...stock, unit: 'kg', workouts, active: { mass: 80 } }, routine)
      expect(JSON.stringify(workouts)).toBe(before)
      expect(e.plan.policy).toBe(prog)
      return [e.sets[0].w, t(...progressionGuidance(e.plan).why)]
    }
    expect(next(10)).toEqual([5, expect.stringContaining('5 kg less help')])
    expect(next(5, {})).toEqual([0, expect.stringContaining('5 kg less help')])
    expect(next(5)).toEqual([5, '5 kg is the minimum available.'])
    expect(next(15, stack([5, 15, 20]))).toEqual([5, expect.stringContaining('10 kg less help')])
    if (prog === 'greyskull') {
      expect(next(5, undefined, 20)).toEqual([5, '5 kg is the minimum available.'])
      expect(next(10, undefined, 20)).toEqual([5, expect.stringContaining('5 kg less help')])
      expect(next(15, undefined, 20)).toEqual([5, expect.stringContaining('double jump of 10 kg')])
    }
  })

it('keeps native work and count warmups legal even when the assistance stack has no usable pin', () => {
  const open = (pins, weight) => buildSessionEntries({
    ...stack(pins), active: { mass: 80 }, workouts: [],
  }, { id: 'r', ex: [{ ...a, weight, warmupSets: 2, sets: 1, reps: 10, prog: 'off', side: true }] })[0]
  for (const row of open([80, 85], 30).sets) {
    expect(row).toMatchObject({ w: null, sides: { L: { w: null }, R: { w: null } } })
  }
  const e = open([5, 30, 40, 45, 50, 60], 35)
  expect(e.sets.map(r => r.w)).toEqual([60, 50, 40])
  expect(e.target.weight).toBe(40)
})

it('opens count and Own assistance ramps on non-harder pins and preserves their reps and facts', () => {
  const S = { ...stack([0, 5, 15, 30, 40, 45, 55, 80]), active: { mass: 80 }, workouts: [] }
  const build = extras => buildSessionEntries(S, { id: 'r', ex: [{ ...a, sets: 1, reps: 10, weight: 30, prog: 'off', ...extras }] })[0].sets
  expect(build({ warmupSets: 2 }).map(r => r.w)).toEqual([45, 40, 30])
  const own = { warmup: 'own', warmupRows: [{ wp: 50, r: 7 }, { wp: 75, r: 4 }] }
  const rows = build(own)
  expect(rows.map(r => [r.w, r.r])).toEqual([[45, 7], [40, 4], [30, 10]])
  const work = [{ ...rows[0], w: 55, edited: true }, rows[1], { ...rows[2], w: 0 }]
  expect(liveReramp(work, loadChoices(S, a).ramp, 0, true).map(r => r.w)).toEqual([55, 5, 0])
  const clamped = build({ ...own, weight: 45 })
  expect(clamped[0].w).toBe(55)
  expect(build({ warmup: 'auto' })).toHaveLength(1)
  expect(weightLadder(S, a, 45).v).toEqual([0, 5, 15, 30, 40, 45, 55])
})

it.each([50, 70, 80])('can log every Own assistance rung on the 5–100 kg stack below %i kg', mass => {
  const pins = stackFromStep(5, 5, 20, true)
  const S = { ...stack(pins), unit: 'kg', active: { id: 'a', start: 1000, mass }, workouts: [] }
  const plan = { ...a, sets: 2, repsMin: 6, reps: 10, prog: 'adp',
    warmup: 'own', warmupRows: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }] }
  for (const w of pins.filter(pin => pin < mass)) {
    const [e] = buildSessionEntries(S, { id: 'r', ex: [plan] })
    expect(changeSet(S, e, 0, 'w', w)).toBe(true)
    expect(e.sets).toHaveLength(4)
    for (const i of [0, 1]) {
      expect(pins).toContain(e.sets[i].w)
      expect(e.sets[i].w).toBeGreaterThanOrEqual(w)
      expect(e.sets[i].w).toBeLessThan(mass)
      expect(toggleLogged(S, e, i)).toBe(true)
    }
  }
})

it('preserves logged warmup limbs and handles native assistance steps below body mass', () => {
  const warm = { phase: 'warmup', w: 10, sides: { L: { w: 10, done: true }, R: { w: 10 } } }
  const step = loadChoices({}, { ...a, inc: 5 }, 80).ramp
  expect(liveReramp([warm, { w: 40 }], step, 0, true)[0]).toBe(warm)
  expect(liveReramp([{ warmup: true }, { w: 60 }], step, 0, true)[0].w).toBe(75)
  expect(liveReramp([{ warmup: true }, { w: 0 }], step, 0, true)[0].w).toBe(5)
})

it('matches sparse physical sums, fractional bases, pin precision and native off-grid stepping', () => {
  const S = { unit: 'kg', plates: { kg: { 5: 1, 3: 1 } } }
  expect(loadChoices(S, { id: '0025' }).list).toEqual([20, 26, 30, 36])
  for (const w of [19, 35.99]) {
    expect(rowLoad('pairs', w, 20, inventoryFor(S)).missing).toBe(0)
    expect(loadChoices(S, { id: '0025' }).valid(w)).toBe(false)
  }
  expect(loadChoices(S, { id: '0841' }).list).toEqual([0, 3, 5, 6, 8, 10, 11, 13, 16])
  const pins = loadChoices(stack([5, 6, 10, 12.25], cfg.id), cfg)
  expect(pins.step(5, 1)).toBe(6)
  expect(pins.step(10, 1)).toBe(12.25)
  expect(loadChoices({}, { ...cfg, inc: 5 }).step(27, 1)).toBe(32)
  S.barWeights = { '0025': 29.25 }
  for (const w of loadChoices(S, { id: '0025' }).list) expect(rowLoad('pairs', w, 29.25, inventoryFor(S)).missing).toBe(0)
  expect(loadChoices(S, { id: '0025' }).valid(45.25)).toBe(true)
})

import { nextDropWeight } from './workout-model.ts'

it('keeps the two posts grid for warm-ups, clears invalid seeds and accepts a logged zero', () => {
  const id = '7384'
  const S = { unit: 'kg', loadKind: { [id]: 'balanced' }, workouts: [], active: { id: 'w', start: Date.UTC(2026, 10, 10) } }
  const start = weight => buildSessionEntries(S, { id: 'r', ex: [{ id, sets: 1, reps: 10, weight, warmupSets: 1, prog: 'off' }] })
  expect(start(22.5)[0].sets.map(s => s.w)).toEqual([11.25, 22.5])
  S.active.entries = start(21)
  const [entry] = S.active.entries
  expect(entry.target.weight).toBeNull()
  expect(entry.sets.map(s => s.w)).toEqual([null, null])
  expect(changeSet(S, entry, 0, 'w', 0)).toBe(true)
  expect(toggleLogged(S, entry, 0)).toBe(true)
  expect(entry.sets[0].w).toBe(0)
})

it('logs a shared sled total for either leg and keeps both actuals across Finish and reopen', () => {
  const id = '1425', start = Date.UTC(2026, 10, 10)
  const cfg = { id, side: true, sets: 1, repsMin: 16, reps: 24, weight: 20, prog: 'adp', warmupSets: 1 }
  const routine = { id: 'r', ex: [cfg] }
  const S = { unit: 'kg', workouts: [], loadKind: { [id]: { kind: 'balanced', _ts: 1 } },
    active: { id: 'a', routineId: 'r', start, exposureStart: start } }
  S.active.entries = buildSessionEntries(S, routine)
  const [e] = S.active.entries, loads = loadChoices(S, cfg)
  expect(e.sets.map(s => s.w)).toEqual([10, 20])
  expect([loads.step(20, 1), loads.step(21.25, 1)]).toEqual([21.25, 22.5])
  expect([loads.valid(0), loads.valid(200)]).toEqual([true, true])
  for (const w of [21, 201.25]) expect(changeSet(S, e, 1, 'w', w, 'R')).toBe(false)
  expect(changeSet(S, e, 1, 'w', 21.25, 'R')).toBe(true)
  expect(e.sets[1].sides).toMatchObject({ L: { w: 21.25 }, R: { w: 21.25 } })
  expect(changeSet(S, e, 1, 'r', 14, 'L')).toBe(true)
  expect(toggleLogged(S, e, 1, 'L')).toBe(true)
  expect(changeSet(S, e, 1, 'w', 22.5, 'R')).toBe(false)
  expect(toggleLogged(S, e, 1, 'L')).toBe(true) // undo leaves the other leg untouched
  expect(e.sets[1].sides.R.done).toBe(false)
  expect(toggleLogged(S, e, 1, 'L')).toBe(true)
  expect(changeSet(S, e, 1, 'r', 10, 'R')).toBe(true)
  expect(toggleLogged(S, e, 1, 'R')).toBe(true)
  S.workouts.push(buildCompletedWorkout(S.active, { end: start + 60000 }))
  const saved = JSON.stringify(S.workouts), completed = S.workouts[0].entries[0].sets.at(-1)
  expect(completed).toMatchObject({ w: 21.25, sides: { L: { w: 21.25, r: 14 }, R: { w: 21.25, r: 10 } } })
  const next = { ...S, active: { id: 'b', routineId: 'r', start: start + 86400000 } }
  const [nextEntry] = buildSessionEntries(next, routine)
  expect(nextEntry.sets.at(-1).sides).toMatchObject({ L: { w: 21.25 }, R: { w: 21.25 } }) // weaker leg held
  expect(JSON.stringify(S.workouts)).toBe(saved)
})

it('opens and edits two posts back-off sets without rounding hundredths to tenths', () => {
  const id = '7384'
  const S = { unit: 'kg', loadKind: { [id]: 'balanced' }, workouts: [], active: { id: 'w', start: Date.UTC(2026, 10, 10) } }
  const [entry] = buildSessionEntries(S, { id: 'r', ex: [{ id, sets: 3, reps: 10, weight: 20, inc: 5, backoff: true, prog: 'off' }] })
  expect(entry.sets.map(s => s.w)).toEqual([20, 18.75, 17.5])
  expect(changeSet(S, entry, 0, 'w', 21.25)).toBe(true)
  expect(entry.sets.map(s => s.w)).toEqual([21.25, 20, 18.75])
})

it.each(['linear', 'adp'])('uses one total for two posts in %s logging and the next workout', prog => {
  const id = '5784', start = Date.UTC(2026, 10, 10)
  const ex = { id, sets: 1, repsMin: 8, reps: 12, inc: 5, prog }
  const routine = { id: 'r', ex: [ex] }
  const S = { unit: 'kg', workouts: [], loadKind: { [id]: 'balanced' }, active: { start, exposureStart: start, id: 'one', routineId: 'r' } }
  if (prog === 'adp') S.plates = { kg: { 10: 1, 1.25: 1 } }
  const loads = loadChoices(S, ex)
  expect(loads.step(0, -1)).toBe(0)
  expect(loads.step(0, 1)).toBe(1.25)
  expect(loads.step(20, 1)).toBe(21.25)
  expect(loads.step(22.5, -1)).toBe(21.25)
  expect(loads.suggested(21)).toBeNull()
  expect(loads.valid(200)).toBe(true)
  expect(loads.valid(201.25)).toBe(false)
  expect(loads.step(198.75, 1)).toBe(200)
  expect(loads.step(200, 1)).toBe(200)
  expect(loads.step(200, -1)).toBe(198.75)
  expect(loads.nearest(230, 190, 1)).toBe(200)
  expect(loads.nearest(230)).toBe(200)
  expect(loads.suggested(201.25)).toBeNull()
  expect(nextDropWeight(20, 20, dropGrid(S, ex))).toBe(16.25)
  S.active.entries = buildSessionEntries(S, routine)
  const [entry] = S.active.entries
  expect(changeSet(S, entry, 0, 'w', 201.25)).toBe(false)
  expect(changeSet(S, entry, 0, 'w', 21)).toBe(false)
  expect(completion(S, { ...entry, sets: [{ w: 21, r: 13 }] }, 0).error).toBe('load')
  expect(changeSet(S, entry, 0, 'w', 20)).toBe(true)
  changeSet(S, entry, 0, 'r', 13)
  expect(toggleLogged(S, entry, 0)).toBe(true)
  S.workouts.push(buildCompletedWorkout(S.active, { end: start + 60000 }))
  expect(S.workouts[0].entries[0].sets[0]).toMatchObject({ w: 20, r: 13 })
  expect(S.workouts[0].entries[0].sets[0].sides).toBeUndefined()
  const saved = JSON.stringify(S.workouts)
  const next = { ...S, active: { start: start + 86400000, id: 'two', routineId: 'r' } }
  const [opened] = buildSessionEntries(next, { ...routine, ex: [{ ...ex, warmupSets: 1 }] })
  expect(opened.sets.map(s => s.w)).toEqual([10, 21.25])
  expect(JSON.stringify(S.workouts)).toBe(saved)
  expect(ex.inc).toBe(5)
})

it.each(['linear', 'adp', 'greyskull'])('keeps %s at the combined two-post maximum without changing past facts', prog => {
  const id = '5784', start = Date.now() - 3 * 86400000
  const ex = { id, sets: 1, repsMin: 6, reps: 8, prog }, routine = { id: 'r', ex: [ex] }
  const S = { unit: 'kg', routines: [routine], workouts: [], loadKind: { [id]: 'balanced' } }
  for (const [day, w] of [198.75, 200, 200].entries()) {
    const at = start + day * 86400000
    S.active = { start: at, exposureStart: at, id: String(day), routineId: routine.id }
    S.active.entries = buildSessionEntries(S, routine)
    const [entry] = S.active.entries
    if (day) expect(entry.sets[0].w).toBe(w)
    expect(changeSet(S, entry, 0, 'w', w)).toBe(true)
    expect(changeSet(S, entry, 0, 'r', prog === 'greyskull' ? 16 : 9)).toBe(true)
    expect(toggleLogged(S, entry, 0)).toBe(true)
    const saved = buildCompletedWorkout(S.active, { end: at + 60000 })
    S.workouts.push(saved)
    expect(finishCompare({ ...S, active: null }, saved)[0].next.w).toBe(200)
  }
  expect(S.workouts.map(session => session.entries[0].sets[0].w)).toEqual([198.75, 200, 200])
  const history = S.workouts.at(-1).entries[0]
  S.active = { editingWorkoutId: 'old' }
  expect(changeSet(S, history, 0, 'w', 201.25)).toBe(true)
  buildSessionEntries({ ...S, active: { id: 'next', start: Date.now(), routineId: routine.id } }, routine)
  expect(history.sets[0].w).toBe(201.25)
})
