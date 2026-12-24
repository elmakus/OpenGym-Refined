import { expect, it } from 'vitest'
import { changeSet, mayLog, weightLocked, hiddenReps, completion, toggleLogged, repStepValue, plateauReps } from './live-logging.ts'
import { buildSessionEntries } from './session-start.js'
import { rowAfterRamp } from './warmup-ramp.js'
import { insertWarmupRow } from './history/warmups.ts'
import { withStack } from './dumbbells.ts'
import { reRoundOpenSets } from './gym-inventory.ts'
import { loadChoices } from './plates.ts'
import { makeSideSet, syncSideAggregate } from './workout-model.ts'
import { copyRowAt } from './history/row-edit.ts'
import { canSwap } from './active-exercise-swap.js'
import { buildCompletedWorkout } from './finish-workout.ts'

const row = (w = 20, r = 8) => ({ w, r, done: false })
const entry = (sets, target = {}) => ({ id: '2330', target, sets })
const state = e => ({ hideSuggestedReps: true, active: { id: 'a', d: '2026-08-03', entries: [e], start: 10000 }, workouts: [], routines: [], unit: 'kg' })

it('keeps native work without an external load loggable, including after clearing optional added weight', () => {
  const S = { ...state(), hideSuggestedReps: false }
  for (const id of ['0857', '0271', '0653', '0011', '0652']) {
    const [e] = buildSessionEntries(S, { prog: 'adp', ex: [{ id, sets: 2, reps: 8 }] })
    expect(e.planned.policy).toBe('linear')
    expect(e.sets[0].w).toBe(0)
    expect(toggleLogged(S, e, 0)).toBe(true)
    changeSet(S, e, 1, 'w', 5)
    changeSet(S, e, 1, 'w', null)
    expect(toggleLogged(S, e, 1)).toBe(true)
    expect(e.sets[1].w).toBe(0)
  }
})

it('locks work by unit on resume and after Undo, leaving warmups and later facts available', () => {
  const e = entry([{ ...row(), warmup: true }, row(), row(), row()])
  const s = state(e)
  expect(mayLog(e, 1)).toBe(true)
  expect(changeSet(s, e, 2, 'r', 3)).toBe(false)
  expect(completion(s, e, 2).error).toBe('order')
  s.hideSuggestedReps = false
  toggleLogged(s, e, 1)
  toggleLogged(s, e, 2)
  toggleLogged(s, e, 1)
  const restored = structuredClone(e)
  expect(restored.sets.map((_, i) => mayLog(restored, i))).toEqual([true, true, true, false])
  expect(changeSet(s, restored, 2, 'r', 17)).toBe(true)
  expect(restored.sets[2]).toMatchObject({ done: true, r: 17 })
  expect(changeSet(s, restored, 2, 'r', 0)).toBe(false)
})

it.each(['profile', 'auto', 'own'])('splits and collapses %s custom warm-up rungs when the working weight changes', source => {
  const warmupRamp = [{ wp: 50, r: 8 }, { wp: 75, r: 5 }]
  const S = { ...state(), warmupAuto: 'all', warmupRamp, stackWeights: withStack({}, '2330', [5, 10, 15, 20, 25, 30, 35, 40]) }
  const cfg = { id: '2330', sets: 2, reps: 10, prog: 'linear', weight: 10,
    ...(source === 'own' ? { warmup: 'own', warmupRows: warmupRamp } : source === 'auto' ? { warmup: 'auto' } : {}) }
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  const warm = () => e.sets.filter(r => r.warmup).map(r => [r.w, r.r])
  expect(warm()).toEqual([[5, 8]])
  expect(changeSet(S, e, 1, 'w', 40)).toBe(true)
  expect(warm()).toEqual([[20, 8], [30, 5]])
  expect(e.sets[1].loadReason).toMatchObject({ kind: 'ramp', w: 40, pct: 75, selected: 30 })
  expect(changeSet(S, e, 2, 'w', 10)).toBe(true)
  expect(warm()).toEqual([[5, 8]])
})

it.each([['all', false], ['compounds', false], ['all', true], ['compounds', true]])('keeps carried manual warm-ups with profile %s custom ramp (automatic row: %s)', (warmupAuto, automatic) => {
  const id = '2330'
  const routine = { id: 'r', ex: [{ id, sets: 2, reps: 10, weight: 40, prog: 'linear' }] }
  const S = { ...state(), hideSuggestedReps: false, startFrom: 'last', warmupAuto,
    warmupRamp: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }],
    stackWeights: withStack({}, id, [5, 10, 15, 20, 25, 30, 35, 40, 45, 50]),
    routines: [routine], workouts: [{ id: 'w', d: '2026-08-01', routineIds: ['r'], entries: [{
      id, rid: 'r', target: { sets: 2, reps: 10, weight: 40 },
      sets: [{ w: 15, r: 12, done: true, phase: 'warmup', warmup: true, edited: true },
        { w: 30, r: 4, done: true, phase: 'warmup', warmup: true, edited: true },
        ...(automatic ? [{ w: 35, r: 10, done: true, phase: 'warmup', warmup: true }] : []),
        { w: 40, r: 10, done: true }, { w: 40, r: 10, done: true }]
    }] }]
  }
  const [e] = buildSessionEntries(S, routine)
  S.active.entries = [e]
  const carried = structuredClone(e.sets.slice(0, 2))
  expect(carried).toMatchObject([
    { w: 15, r: 12, done: false, edited: true, loadReason: { kind: 'last', selected: 15 } },
    { w: 30, r: 4, done: false, edited: true, loadReason: { kind: 'last', selected: 30 } }
  ])
  for (const row of carried) {
    expect(row.wp).toBeUndefined()
    expect(row.wb).toBeUndefined()
    expect(row.weightOrigin).toBeUndefined()
  }
  const work = automatic ? 3 : 2
  const before = structuredClone(e.sets)
  expect(changeSet(S, e, work, 'w', 50)).toBe(true)
  expect(e.sets.slice(0, 2)).toEqual(carried)
  expect(e.sets.filter(r => r.warmup)).toHaveLength(work)
  if (automatic) expect(e.sets[2]).toMatchObject({ w: 40, warmup: true, done: false })
  expect(e.sets.slice(work).map(r => r.w)).toEqual([50, 50])
  for (let i = 0; i < before.length; i++) expect(rowAfterRamp(before, e.sets, i)).toBe(i)
})

it('expands an entirely collapsed custom profile ramp on a later work weight edit', () => {
  const S = { ...state(), warmupAuto: 'all', warmupRamp: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }],
    stackWeights: withStack({}, '2330', [5, 10, 15, 20, 25, 30, 35, 40]) }
  const [e] = buildSessionEntries(S, { ex: [{ id: '2330', sets: 2, reps: 10, prog: 'linear', weight: 5 }] })
  expect(e.sets.filter(r => r.warmup)).toEqual([])
  expect(changeSet(S, e, 0, 'w', 40)).toBe(true)
  expect(e.sets.filter(r => r.warmup).map(r => [r.w, r.r])).toEqual([[20, 8], [30, 5]])
})

it('rebuilds percentage rungs without zeroing or merging extra manually edited warm-ups', () => {
  const S = { ...state(), hideSuggestedReps: false, warmupAuto: 'all',
    warmupRamp: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }],
    stackWeights: withStack({}, '2330', [5, 10, 15, 20, 25, 30, 35, 40]) }
  const cfg = { id: '2330', sets: 2, reps: 10, prog: 'linear', weight: 20 }
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  S.active.entries = [e]
  // Manual rows can be added even to an exercise that started with percentage rungs.
  for (const weight of [5, 10]) {
    e.sets = insertWarmupRow(e.sets, 'reps', cfg, 5)
    const i = e.sets.findIndex(r => !r.warmup) - 1
    expect(changeSet(S, e, i, 'w', weight)).toBe(true)
  }
  const before = structuredClone(e.sets)
  expect(changeSet(S, e, 4, 'w', 40)).toBe(true)
  expect(e.sets.slice(0, 2).map(r => [r.w, r.r])).toEqual([[20, 8], [30, 5]])
  expect(e.sets.slice(2, 4)).toEqual(before.slice(2, 4))
  expect(rowAfterRamp(before, e.sets, 2)).toBe(2)
  expect(rowAfterRamp(before, e.sets, 3)).toBe(3)
})

it.each(['own', 'auto'])('retains edited and logged %s custom rungs when the lighter work load would omit both', source => {
  const ramp = [{ wp: 50, r: 8 }, { wp: 75, r: 5 }]
  const S = { ...state(), hideSuggestedReps: false, stackWeights: withStack({}, '2330', [10, 25, 35, 50]), warmupRamp: ramp }
  const cfg = { id: '2330', sets: 2, reps: 10, prog: 'linear', warmup: source, ...(source === 'own' ? { warmupRows: ramp } : {}) }
  const [e] = buildSessionEntries(S, { id: 'r', ex: [cfg] })
  S.active.entries = [e]
  changeSet(S, e, 0, 'w', 50)
  changeSet(S, e, 0, 'w', 10)
  toggleLogged(S, e, 1)
  Object.assign(e.sets[1], { note: 'logged note', media: ['warmup-media'] })
  const warmups = structuredClone(e.sets.slice(0, 2))
  expect(warmups).toMatchObject([{ w: 10, edited: true }, { w: 35, done: true }])
  for (const w of [10, 25, 50]) {
    expect(changeSet(S, e, 2, 'w', w)).toBe(true)
    expect(e.sets.slice(0, 2)).toEqual(warmups)
    expect(e.sets.slice(2).map(s => s.w)).toEqual([w, w])
    expect(mayLog(e, 3)).toBe(false)
  }
})

it.each(['L', 'R'])('shares work and warmup weights until either side (%s) is done', first => {
  const other = first === 'R' ? 'L' : 'R'
  const e = entry([{ ...makeSideSet(row()), warmup: true }, makeSideSet(row()), makeSideSet(row())], { side: true })
  const s = { ...state(e), hideSuggestedReps: false, stackWeights: withStack({}, e.id, [20, 37, 41]) }
  for (const i of [0, 1]) {
    expect(changeSet(s, e, i, 'w', 30, first)).toBe(false)
    expect(changeSet(s, e, i, 'w', 37, first)).toBe(true)
    expect(e.sets[i].sides[other].w).toBe(37)
    toggleLogged(s, e, i, first)
    expect(weightLocked(e, i)).toBe(true)
    expect(changeSet(s, e, i, 'w', 41, other)).toBe(false)
    changeSet(s, e, i, 'r', 11, other)
    expect(e.sets[i].sides[first]).toMatchObject({ w: 37, r: 4, done: true })
    expect(mayLog(e, 2, 'L')).toBe(false)
    toggleLogged(s, e, i, other)
    expect(mayLog(e, 2, 'L')).toBe(i === 1)
    toggleLogged(s, e, i, first)
    expect(weightLocked(e, i)).toBe(true)
    toggleLogged(s, e, i, other)
    expect(weightLocked(e, i)).toBe(false)
  }
})

it('treats timed L/R holds as one unit even right first, with independent seconds', () => {
  const e = entry(['L','R','L','R'].map(side => ({ side, sec: 30, w: 0 })), { mode: 'time', side: true })
  const s = state(e)
  changeSet(s, e, 1, 'w', 5)
  toggleLogged(s, e, 1)
  expect(mayLog(e, 3)).toBe(false)
  expect(changeSet(s, e, 0, 'w', 2)).toBe(false)
  changeSet(s, e, 0, 'sec', 15)
  expect(e.sets.slice(0, 2)).toMatchObject([{ sec: 15, w: 5 }, { sec: 30, w: 5, done: true }])
  toggleLogged(s, e, 0)
  expect(mayLog(e, 3)).toBe(true)
  toggleLogged(s, e, 0)
  expect(mayLog(e, 2)).toBe(false)
})

it('starts timed pairs together even if an earlier limb was undone before saving', () => {
  const cfg = { id: '2330', mode: 'time', side: true, sec: 30, sets: 2, prog: 'time' }
  const prev = entry([5, 5, 10, 10].map((w, i) => ({ side: i % 2 ? 'R' : 'L', sec: 30, w, done: i !== 0 })), cfg)
  const s = state(prev)
  s.workouts = [buildCompletedWorkout({ ...s.active, exposureStart: 10000 }, { end: 20000 })]
  const [next] = buildSessionEntries(s, { ex: [cfg] })
  expect(next.sets.map(x => x.w)).toEqual([5, 5, 10, 10])
})

it('does not prescribe harder or unavailable warm-ups after a change of stack or body mass', () => {
  const recheck = (id, pins, mass = 80) => {
    const s = state({ id, target: { id, reps: 10 }, sets: [
      { ...row(50), warmup: true, edited: true },
      { ...row(45), warmup: true, wp: 50 },
      { ...row(30), done: true },
    ] })
    s.active.mass = mass
    s.stackWeights = withStack(s, id, pins)
    reRoundOpenSets(s)
    return s.active.entries[0].sets.map(r => r.w)
  }
  expect(recheck('0017', [40, 55])).toEqual([50, 55, 30])
  expect(recheck('0017', [5, 10])).toEqual([50, null, 30])
  expect(recheck('0017', [80, 90])).toEqual([50, null, 30])
  expect(recheck('0017', [], 30)).toEqual([50, null, 30])
  expect(recheck('2330', [40, 55])).toEqual([50, null, 30])
})

it.each([false, true])('refreshes automatic assistance only after the last warmup tick is undone (paired %s)', side => {
  const S = { ...state(), stackWeights: withStack({}, '0017', Array.from({ length: 20 }, (_, i) => 5 * (i + 1))) }
  S.active.mass = 80
  const cfg = { id: '0017', side, sets: 2, reps: side ? 20 : 10, prog: 'adp',
    warmup: 'own', warmupRows: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }] }
  const [e] = buildSessionEntries(S, { id: 'r', ex: [cfg] })
  S.active.entries = [e]
  const limb = side ? 'R' : undefined
  expect(changeSet(S, e, 0, 'w', 30, limb)).toBe(true)
  expect(changeSet(S, e, 0, 'r', 9, limb)).toBe(true)
  expect(changeSet(S, e, 1, 'w', 55, limb)).toBe(true)
  expect(toggleLogged(S, e, 0, limb)).toBe(true)
  if (side) expect(toggleLogged(S, e, 0, 'L')).toBe(true)
  expect(changeSet(S, e, 2, 'w', 50, limb)).toBe(true)
  expect(e.sets[0]).toMatchObject({ w: 45, done: true })
  if (side) {
    expect(toggleLogged(S, e, 0, 'L')).toBe(true)
    expect(e.sets[0].sides.R).toMatchObject({ w: 45, done: true, r: 9 })
  }
  expect(toggleLogged(S, e, 0, limb)).toBe(true)
  expect(e.sets.map(s => s.w)).toEqual([75, 55, 50, 50])
  if (side) expect(e.sets[0].sides).toMatchObject({ L: { w: 75, r: 8 }, R: { w: 75, r: 9 } })
  else expect(e.sets[0].r).toBe(9)
})

it('keeps manual and partly logged assistance while a rep edit leaves the shared pin automatic', () => {
  const S = { ...state(), stackWeights: withStack({}, '0017', Array.from({ length: 20 }, (_, i) => 5 * (i + 1))) }
  const cfg = { id: '0017', side: true, sets: 2, repsMin: 16, reps: 24, prog: 'adp',
    warmup: 'own', warmupRows: [{ wp: 50, r: 8 }, { wp: 60, r: 6 }, { wp: 75, r: 5 }] }
  const [e] = buildSessionEntries(S, { id: 'r', ex: [cfg] })
  S.active.entries = [e]
  changeSet(S, e, 0, 'w', 40, 'R')
  changeSet(S, e, 0, 'r', 9, 'R')
  expect(changeSet(S, e, 1, 'w', 55, 'L')).toBe(true)
  expect(toggleLogged(S, e, 2, 'L')).toBe(true)
  const protectedRows = structuredClone(e.sets.slice(1, 3))
  // The working weight was cleared before another exercise asked for mass.
  expect(changeSet(S, e, 3, 'w', null, 'R')).toBe(true)
  S.active.mass = 50
  reRoundOpenSets(S)
  const current = S.active.entries[0]
  expect(current.sets[0].w).toBe(45)
  changeSet(S, current, 3, 'w', 20, 'L')
  expect(current.sets[0].sides).toMatchObject({ L: { w: 30, r: 8 }, R: { w: 30, r: 9 } })
  expect(current.sets.slice(1, 3)).toEqual(protectedRows)
  expect(toggleLogged(S, current, 1, 'R')).toBe(false)
})

it('keeps a timed hold unweighted until a legal optional load is chosen', () => {
  const cfg = { id: '0289', mode: 'time', side: true, sec: 30, sets: 2, warmupSets: 1 }
  const s = { ...state(), dumbbells: { kg: { weights: [5, 10] } } }
  const [e] = buildSessionEntries(s, { ex: [cfg] })
  s.active.entries = [e]
  expect(e.sets.map(r => r.w)).toEqual([0, 0, 0, 0, 0])
  expect(loadChoices(s, cfg).step(5, -1)).toBe(0)
  expect(changeSet(s, e, 2, 'w', 6)).toBe(false)
  changeSet(s, e, 2, 'w', 5)
  changeSet(s, e, 2, 'w', null)
  expect(e.sets[1].w).toBe(0)
  changeSet(s, e, 2, 'w', 10)
  expect(toggleLogged(s, e, 2)).toBe(true)
  s.dumbbells.kg.weights = [5, 8]
  reRoundOpenSets(s)
  expect(s.active.entries[0].sets.map(r => r.w)).toEqual([0, 10, 10, 8, 8])
  expect(completion(s, s.active.entries[0], 1).error).toBe('load')
})

const press = { id: '2330', sets: 3, repsMin: 8, reps: 15, prog: 'adp' }
const exposure = (end, reps, w = 50, cfg = press) => {
  const [e] = buildSessionEntries(state(), { id: 'r', ex: [cfg] })
  e.sets = reps.map(r => typeof r === 'number' ? { w, r, done: true } : r)
  const start = end - 100
  return buildCompletedWorkout({ id: String(end), start, exposureStart: start, entries: [e] }, { end })
}
const targets = (S, e) => {
  const goals = plateauReps(S, e)
  return e.sets.map(s => goals.get(s))
}

it('suggests one more than each ordinary set’s best after two compatible exposures, without changing the prescription or facts', () => {
  const S = { ...state(), stackWeights: withStack({}, press.id, [45, 50]) }
  S.workouts = [exposure(1000, [15, 13, 11]), exposure(2000, [14, 14, 10])]
  S.active.entries = buildSessionEntries(S, { id: 'r', ex: [press] })
  const [e] = S.active.entries
  const before = structuredClone(S)
  expect(targets(S, e)).toEqual([16, 15, 12])
  expect(S).toEqual(before)
  S.active.start += 60 * 86400000
  S.workouts.push(exposure(3000, [12, 11, 9]))
  expect(targets(S, e)).toEqual([16, 15, 12])
  S.workouts.push(exposure(4000, [12, 16, 9]))
  expect(targets(S, e)).toEqual([16, 17, 12])
})

it('requires two prior consecutive matching anchors, stopping at a change in either direction', () => {
  const S = state()
  const [e] = buildSessionEntries(S, { ex: [press] })
  S.active.entries = [e]
  changeSet(S, e, 0, 'w', 50)
  const goal = () => plateauReps(S, e).get(e.sets[0])
  expect(goal()).toBeUndefined()
  S.workouts.push(exposure(1000, [20, 14, 13, 12, 11], 50, { ...press, sets: 5 }))
  expect(goal()).toBeUndefined()
  S.workouts.unshift(exposure(3000, [10]), exposure(2000, [9], 52.5))
  expect(goal()).toBeUndefined()
  S.workouts.push(exposure(4000, [11]))
  expect(goal()).toBe(12)
  for (const w of [47.5, 50.01, 52.5]) {
    expect(changeSet(S, e, 0, 'w', w)).toBe(true)
    expect(goal()).toBeUndefined()
  }
})

it('follows compatible work across routines and set counts, ignoring ineligible sessions and the current exposure', () => {
  const S = state()
  S.active.exposureStart = 9000
  const old = exposure(1000, [12, 11], 50, { ...press, sets: 2 })
  old.routineId = 'other'
  old.entries[0].brand = 'old'
  const [e] = buildSessionEntries(S, { id: 'r', ex: [press] })
  changeSet(S, e, 0, 'w', 50)
  const different = exposure(3000, [25], 60)
  const previous = different.entries[0]
  S.workouts = [old, exposure(5000, [10]), { ...exposure(6000, [22]), id: S.active.id },
    exposure(9000, [23]), exposure(9500, [24])]
  for (const patch of [{ first: false }, { repsMin: 9 }, { policy: 'double' }]) {
    previous.planned = { ...e.planned, ...patch }
    expect(plateauReps({ ...S, workouts: [...S.workouts, different] }, e).get(e.sets[0])).toBe(13)
  }
  previous.planned = e.planned
  for (const patch of [{ noProg: true }, { deload: true }, { override: true }, { sessionTarget: true }, { id: '0025' }]) {
    const excluded = { ...different, entries: [{ ...previous, ...patch }] }
    expect(plateauReps({ ...S, workouts: [...S.workouts, excluded] }, e).get(e.sets[0])).toBe(13)
  }
  expect(targets(S, e)).toEqual([13, 12, undefined])
})

it('uses the native dumbbell conversion across a merge, excluding loads with no declared meaning', () => {
  const cfg = { ...press, id: '0289', dbLoad: 'each' }
  const older = exposure(1000, [12], 40, { ...cfg, dbLoad: 'total' })
  older.entries[0].id = 'old'
  const S = { ...state(), exMerged: { old: { into: cfg.id } }, workouts: [
    older, exposure(2000, [20], 20, { ...cfg, dbLoad: 'as' }), exposure(3000, [10], 20, cfg),
  ] }
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  expect(e.sets[0].w).toBe(20)
  expect(targets(S, e)[0]).toBe(13)
  expect(older.entries[0].sets[0].w).toBe(40)
})

it('uses only matching actuals at the original work ordinal through mixed loads, holes and partial Finish', () => {
  const S = state()
  const [e] = buildSessionEntries(S, { ex: [{ ...press, sets: 4 }] })
  changeSet(S, e, 0, 'w', 50)
  const a = exposure(1000, [12, 10, 9]), b = exposure(2000, [11, 14, 8])
  const second = b.entries[0].sets[1]
  second.w = 52.5
  S.workouts = [a, b, exposure(3000, [row(50, 20), 21])]
  expect(targets(S, e)).toEqual([13, 11, 10, undefined])
  e.sets[1].w = 52.5
  expect(targets(S, e)[1]).toBeUndefined()
  e.sets[1].w = 50
  a.entries[0].sets.splice(1, 1)
  e.sets.unshift({ ...row(50, 5), warmup: true })
  b.entries[0].sets.unshift({ w: 50, r: 30, done: true, warmup: true })
  for (const patch of [{ done: false }, { workIndex: undefined }, { r: 0 }, { r: -1 }, { r: 8.5 }, { w: null }, { w: -1 }]) {
    Object.assign(second, { done: true, workIndex: 1, w: 50, r: 17 }, patch)
    expect(targets(S, e)).toEqual([undefined, 13, undefined, 10, undefined])
  }
})

it('only offers goals for untouched hidden work eligible for progression', () => {
  const S = state()
  S.workouts = [exposure(1000, [11, 10, 9]), exposure(2000, [10, 9, 8])]
  const [e] = buildSessionEntries(S, { ex: [press] })
  expect(plateauReps(S, e).size).toBe(3)
  expect(plateauReps({ ...S, hideSuggestedReps: false }, e).size).toBe(0)
  for (const patch of [{ noProg: true }, { deload: true }, { sessionTarget: true }, { override: true }])
    expect(plateauReps(S, { ...e, ...patch }).size).toBe(0)
  Object.assign(e.sets[0], { done: true, r: 10 })
  Object.assign(e.sets[1], { repOrigin: 'manual', r: 0 })
  Object.assign(e.sets[2], { repOrigin: 'revealed', r: 9 })
  expect(plateauReps(S, e).size).toBe(0)
})

it('matches the entered assistance pin across changed or unknown masses, subject to native legality', () => {
  const cfg = { ...press, id: '0017' }
  const S = { ...state(), stackWeights: withStack({}, cfg.id, Array.from({ length: 20 }, (_, i) => 5 * (i + 1))) }
  S.workouts = [{ ...exposure(500, [21], 25, cfg), mass: 65 },
    { ...exposure(1000, [12], 30, cfg), mass: 70 }, exposure(2000, [10], 30, cfg)]
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  const goal = () => plateauReps(S, e).get(e.sets[0])
  for (const mass of [70, 75, 69, null]) {
    S.active.mass = mass
    expect(goal()).toBe(13)
  }
  S.active.mass = 65
  for (const w of [25, 35]) {
    expect(changeSet(S, e, 0, 'w', w)).toBe(true)
    expect(goal()).toBeUndefined()
  }
  changeSet(S, e, 0, 'w', 30)
  S.active.mass = 30
  expect(goal()).toBeUndefined()
  expect(completion(S, e, 0).error).toBe('assistance')
})

it('keeps an earned fifth floor set hidden until it has its own actual', () => {
  const cfg = { ...press, id: '0017', sets: 4, repsMin: 6, reps: 10 }
  const S = { ...state(), stackWeights: withStack({}, cfg.id, [5, 10]) }
  for (let r = 6; r <= 10; r++) {
    const rows = Array.from({ length: 4 }, () => ({ w: 5, r, done: true, floor: 5 }))
    S.workouts.push(exposure(r * 500, rows, 5, cfg))
  }
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  expect(e.target).toMatchObject({ sets: 5, reps: 6 })
  expect(targets(S, e)).toEqual([11, 11, 11, 11, undefined])
})

it.each(['0017', '0841'])('distinguishes legal zero from a missing or changed pin or added load (%s)', id => {
  const cfg = { ...press, id }
  const S = state()
  if (id === '0017') S.stackWeights = withStack({}, id, [0, 5, 10])
  else S.plates = { kg: { 5: 2 } }
  S.workouts = [{ ...exposure(1000, [12], 0, cfg), mass: 70 }, exposure(2000, [11], 0, cfg)]
  S.active.mass = 80
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  expect(plateauReps(S, e).get(e.sets[0])).toBe(13)
  for (const w of [5, null]) {
    expect(changeSet(S, e, 0, 'w', w)).toBe(true)
    expect(plateauReps(S, e).size).toBe(0)
  }
})

it('uses a complete equal first pair for continuity but individual limb facts for each target', () => {
  const cfg = { ...press, side: true, repsMin: 16, reps: 30 }
  const pair = (l, r) => syncSideAggregate({ sides: {
    L: { w: 50, r: l, done: true }, R: { w: 50, r: r ?? 8, done: r != null },
  } })
  const S = state()
  const a = exposure(1000, [pair(12, 10), pair(9, 8)], 50, cfg)
  const b = exposure(2000, [pair(11, 13), pair(10), pair(7)], 50, cfg)
  S.workouts = [a, b]
  const [e] = buildSessionEntries(S, { ex: [cfg] })
  const goals = plateauReps(S, e)
  expect(e.sets.map(({ sides }) => [goals.get(sides.L), goals.get(sides.R)])).toEqual([[13, 14], [11, 9], [8, undefined]])
  e.sets[0].sides.R.w = 45
  expect(plateauReps(S, e).size).toBe(0)
  e.sets[0].sides.R.w = 50
  b.entries[0].sets[0].sides.R.w = 45
  expect(plateauReps(S, e).size).toBe(0)
})

it('hides suggestions, rejects the first blank and zero, copies only the last actual and restores its seed on Undo', () => {
  const e = entry([{ ...row(10, 7), warmup: true, done: true }, row(0), row(15), row(40)])
  const s = state(e)
  expect(completion(s, e, 1).error).toBe('reps')
  changeSet(s, e, 1, 'r', 0)
  expect(completion(s, e, 1).error).toBe('reps')
  changeSet(s, e, 1, 'r', 26)
  toggleLogged(s, e, 1)
  expect(completion(s, e, 2)).toEqual({ copy: 26 })
  toggleLogged(s, e, 2)
  changeSet(s, e, 1, 'r', 4)
  expect(e.sets[2]).toMatchObject({ done: true, w: 15, r: 26 })
  const saved = buildCompletedWorkout(s.active, { end: 20000 })
  expect(saved.entries[0].sets[2]).not.toHaveProperty('repOrigin')
  expect(saved.entries[0].sets[2]).not.toHaveProperty('repSeed')
  toggleLogged(s, e, 2)
  expect(hiddenReps(s, e, e.sets[2])).toBe(true)
  expect(e.sets[2].r).toBe(8)
  toggleLogged(s, e, 1)
  expect(hiddenReps(s, e, e.sets[1])).toBe(false)
  e.sets[1].done = e.sets[2].done = true
  e.sets[2].r = 0
  expect(completion(s, e, 3).error).toBe('reps')
})

it('copies only from the matching side and never overwrites a reveal', () => {
  const e = entry([makeSideSet(row(35)), makeSideSet(row(35))], { side: true })
  const s = state(e)
  for (const k of ['L','R']) {
    changeSet(s, e, 0, 'r', k === 'R' ? 16 : 10, k)
    toggleLogged(s, e, 0, k)
    expect(hiddenReps(s, e, e.sets[0], e.sets[0].sides[k])).toBe(false)
  }
  toggleLogged(s, e, 1, 'R')
  expect(e.sets[1].sides.R.r).toBe(16)
  expect(completion(s, e, 1, 'L')).toEqual({ copy: 10 })
  changeSet(s, e, 1, 'r', 7, 'L', 'revealed')
  toggleLogged(s, e, 1, 'L')
  toggleLogged(s, e, 1, 'L')
  expect(e.sets[1].sides.L).toMatchObject({ r: 7, done: false, repOrigin: 'revealed' })
})

it('reveals the per-ordinal Forecast on either direction, preserves the seed on fallback, and respects actual deload', () => {
  const e = entry([row(35), row(35)])
  const s = state(e)
  s.workouts = [{ end: 5000, entries: [entry([{ ...row(35, 13), done: true, workIndex: 0 }])] }]
  for (const d of [-1, 1]) expect(repStepValue(s, e, 0, d)).toEqual([13, 'revealed'])
  expect(repStepValue(s, e, 1, -1)).toEqual([8, 'revealed'])
  changeSet(s, e, 0, 'r', 13, undefined, 'revealed')
  expect(repStepValue(s, e, 0, -1)).toEqual([12, 'manual'])
  e.noProg = true
  expect(hiddenReps(s, e, e.sets[1])).toBe(true)
  e.deload = true
  expect(hiddenReps(s, e, e.sets[1])).toBe(false)
})

it('does not turn a blank first load into zero or an inventory minimum, initializes a prescribed ramp on entry', () => {
  const s = { ...state(null), stackWeights: withStack({}, '2330', [10, 20, 35]) }
  const [e] = buildSessionEntries(s, { id: 'r', ex: [{ id: '2330', sets: 2, reps: 8, weight: 0, warmup: 'own', warmupRows: [{ wp: 50, r: 6 }] }] })
  s.active.entries = [e]
  expect(e.sets[0].w).toBeNull()
  expect(completion(s, e, 0).error).toBe('missing')
  expect(changeSet(s, e, 0, 'w', 35)).toBe(true)
  expect(e.sets.map(r => r.w)).toEqual([10, 35, 35])
})

it.each([false, true])('numbers work before filtering after ramp insertion and Undo (paired %s)', side => {
  const s = { ...state(), hideSuggestedReps: false }
  s.active.exposureStart = s.active.start
  const cfg = { id: '2330', sets: 2, side, reps: side ? 16 : 8, warmup: 'own', warmupRows: [{ wp: 50, r: 6 }] }
  const [e] = buildSessionEntries(s, { id: 'r', ex: [cfg] })
  s.active.entries = [e]
  const limbs = side ? ['R', 'L'] : [undefined]
  expect(changeSet(s, e, 0, 'w', 40, limbs[0])).toBe(true)
  expect(e.sets.map(set => set.w)).toEqual([20, 40, 40])
  for (const i of [1, 2, 1]) for (const limb of limbs) expect(toggleLogged(s, e, i, limb)).toBe(true)
  const [warmup, first, second] = buildCompletedWorkout(s.active).entries[0].sets
  expect(warmup.workIndex).toBeUndefined()
  expect(first).toMatchObject({ done: false, workIndex: 0 })
  expect(second).toMatchObject({ done: true, workIndex: 1 })
})

it.each([null, 0, 5, 6, 10])('checks manual timed load %s against stock and requires positive seconds', w => {
  const e = { id: '0289', target: { mode: 'time' }, sets: [{ sec: 0, w }] }
  const s = { ...state(e), dumbbells: { kg: { weights: [5, 10] } } }
  expect(toggleLogged(s, e, 0)).toBe(false)
  e.sets[0].sec = 32
  expect(toggleLogged(s, e, 0)).toBe(w !== 6)
})

it('preserves the performed assistance floor until both limbs are undone', () => {
  const e = { id: '0017', target: { side: true }, sets: [makeSideSet(row(5, 20))] }
  const s = { ...state(e), hideSuggestedReps: false, stackWeights: withStack({}, e.id, [5, 10]) }
  for (const [side, expected] of [['R', 5], ['L', 5], ['R', 5], ['L', undefined]]) {
    expect(toggleLogged(s, e, 0, side)).toBe(true)
    expect(e.sets[0].floor).toBe(expected)
  }
})

it('corrects a past measured load without applying current pins or reramping warmups', () => {
  const e = entry([{ ...row(15), warmup: true, wp: 50 }, { ...row(27), done: true, workIndex: 0 }])
  const s = { ...state(e), stackWeights: withStack({}, e.id, [5, 30, 45]) }
  s.active.editingWorkoutId = 'a'
  expect(changeSet(s, e, 1, 'w', 32)).toBe(true)
  expect(e.sets.map(set => set.w)).toEqual([15, 32])
  for (const w of [-2, NaN, Infinity]) expect(changeSet(s, e, 1, 'w', w)).toBe(false)
  expect(e.sets[1].w).toBe(32)
})

it('waits for both equal-load limbs before asking, then blocks further logging and edits', () => {
  const e = { id: '0017', target: { side: true, weight: 20, reps: 16 }, planned: { reps: 16, policy: 'adp', resistance: 'assisted' },
    sets: [{ ...makeSideSet(row()), warmup: true }, makeSideSet(row()), makeSideSet(row())] }
  const s = { ...state(e), hideSuggestedReps: false }
  for (const [i, side] of [[0, 'L'], [0, 'R'], [1, 'R']]) {
    expect(toggleLogged(s, e, i, side)).toBe(true)
    expect(s.active.massPrompt).toBeUndefined()
  }
  expect(toggleLogged(s, e, 1, 'L')).toBe(true)
  expect(s.active.massPrompt).toBe('pending')
  expect(toggleLogged(s, e, 2, 'L')).toBe(false)
  expect(changeSet(s, e, 1, 'r', 11, 'L')).toBe(false)
})

it.each([{ deload: true }, { override: true }, { planned: { policy: 'adp', resistance: 'unknownHelp' } }])('does not ask for excluded evidence %j', patch => {
  const e = { id: '0017', planned: { policy: 'adp', resistance: 'assisted' }, target: {}, sets: [row()], ...patch }
  const s = { ...state(e), hideSuggestedReps: false }
  expect(toggleLogged(s, e, 0)).toBe(true)
  expect(s.active.massPrompt).toBeUndefined()
})

it.each(['L', 'R'])('keeps a started timed span together through cascade, refresh and Undo (%s first)', side => {
  const e = { id: '0289', target: { mode: 'time', side: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ side, sec: 30, w: 5 })) }
  const s = state(e)
  const lead = side === 'L' ? 2 : 3
  for (const i of [1, 0, lead, 0, 1]) expect(toggleLogged(s, e, i)).toBe(true)
  expect(changeSet(s, e, 0, 'w', 10)).toBe(true)
  expect(e.sets.map(r => r.w)).toEqual([10, 10, 5, 5])
  expect(changeSet(s, e, lead, 'sec', 19)).toBe(true)
  s.dumbbells = { kg: { weights: [10, 12] } }
  expect(reRoundOpenSets(s)).toBe(0)
  expect(e.sets[lead]).toMatchObject({ sec: 19, done: true, w: 5 })
  expect(e.sets[5 - lead]).toMatchObject({ sec: 30, w: 5 })
  expect(mayLog(e, 5 - lead)).toBe(false)
})

it('a performed hold remains protected after correction and Undo, without copying its live flag', () => {
  const e = entry([{ sec: 12, planSec: 30, held: true, w: 0 }], { mode: 'time' })
  const s = state(e)
  expect(changeSet(s, e, 0, 'sec', 14)).toBe(true)
  expect(e.sets[0].planSec).toBeUndefined()
  toggleLogged(s, e, 0)
  expect(buildCompletedWorkout(s.active).entries[0].sets[0]).not.toHaveProperty('held')
  toggleLogged(s, e, 0)
  expect(canSwap(s.active, 0)).toBe(false)
  expect(copyRowAt(e.sets, 0)[1]).not.toHaveProperty('held')
})

it.each([0, -1, null, Infinity, NaN])('requires a finite positive duration, including on correction (%s)', sec => {
  const e = entry([{ sec, w: 0 }], { mode: 'time' })
  const s = state(e)
  expect(toggleLogged(s, e, 0)).toBe(false)
  e.sets[0] = { sec: 45, done: true }
  expect(changeSet(s, e, 0, 'sec', sec)).toBe(false)
  expect(e.sets[0].sec).toBe(45)
})

it('keeps warmups and past entries visible', () => {
  const e = entry([{ ...row(20, 15), done: true }, { ...row(10, 5), warmup: true }, row(25)])
  const S = state(e)
  expect(hiddenReps(S, e, e.sets[1])).toBe(false)
  expect(completion(S, e, 1)).toEqual({})
  S.active.backfill = {}
  expect(hiddenReps(S, e, e.sets[2])).toBe(false)
})

it('cannot skip over a warmup or special row when copying a hidden blank', () => {
  const e = entry([{ ...row(20, 15), done: true }, row(10, 5), row(25)])
  const S = state(e)
  for (const barrier of [{ warmup: true }, { type: 'dropset' }, { type: 'restpause' }, { r: 0 }]) {
    e.sets[1] = { ...row(), done: true, ...barrier }
    expect(completion(S, e, 2)).toEqual({ error: 'reps' })
  }
})

it.each(['L', 'R'])('copies the preceding %s actual across loads and restores its seed on Undo', side => {
  const e = entry([makeSideSet(row(20, 16)), makeSideSet(row(25, 16))], { side: true, repsMin: 16, reps: 24 })
  const S = state(e), other = side === 'L' ? 'R' : 'L'
  for (const k of [other, side]) {
    changeSet(S, e, 0, 'r', k === side ? 15 : 11, k)
    expect(toggleLogged(S, e, 0, k)).toBe(true)
  }
  expect(toggleLogged(S, e, 1, side)).toBe(true)
  changeSet(S, e, 0, 'r', 13, side)
  expect(e.sets[1].sides[side]).toMatchObject({ w: 25, r: 15, repOrigin: 'copied', done: true })
  expect(completion(S, e, 1, other)).toEqual({ copy: 11 })
  expect(toggleLogged(S, e, 1, side)).toBe(true)
  expect(hiddenReps(S, e, e.sets[1], e.sets[1].sides[side])).toBe(true)
  expect(repStepValue(S, e, 1, -1, side)).toEqual([8, 'revealed'])
})
