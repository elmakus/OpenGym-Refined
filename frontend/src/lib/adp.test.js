import { expect, it } from 'vitest'
import { t } from './i18n-core.ts'
import { progressionGuidance } from './progression-copy.js'
import { loadExplanation } from './load-reason.ts'
import { adpResults, refreshAdp } from './adp.ts'
import { changeSet, hiddenReps, toggleLogged } from './live-logging.ts'
import { eligible } from './work-evidence.ts'
import { buildSessionEntries } from './session-start.js'
import { buildCombinedEntries } from './session-merge.js'
import { addDeload } from './deload-cycle.js'
import { todayISO, weekKey } from './format.ts'
import { finishCompare } from './finish-compare.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { nextPrescription, policyFor, profileRule, ROUTINE_POLICIES } from './progression.ts'
import { stackFromStep, withStack } from './dumbbells.ts'

const cfg = { id: '2330', sets: 4, repsMin: 8, reps: 12, inc: 2.5, weight: 0, prog: 'adp' }
const start = 2e12
const state = (workouts = [], patch = {}) => ({ unit: 'kg', routines: [], workouts, active: { start, exposureStart: start, mass: 80 }, ...patch })
const open = (S, c = cfg, later = false) => buildSessionEntries(S, { id: 'r', ex: [...later ? [{ id: '0025', reps: 8 }] : [], c] }).at(-1)
const row = (w, r) => ({ w, r, done: true })
const work = (rows, c = cfg, later = false) => ({ ...open(state(), c, later), sets: rows })
const prior = (entry, age = 1000, mass = 80) => ({
  id: String(age), entries: [{ ...entry, sets: entry.sets.map((set, workIndex) => ({ workIndex, ...set })) }], completedAt: start - age, mass,
})
const result = (rows, c = cfg, S = state()) => adpResults(S, work(rows, c), S.active)

it.each([
  ['2330', 67.5, 15, 75, undefined], ['0017', 30, 13, 28, 80], ['0841', 20, 13, 24, 80],
])('capturing a %s correction leaves the recommendation unchanged', (id, w, reps, selected, mass) => {
  const S = state(), ex = { ...cfg, id, inc: id === '2330' ? 2.5 : 1 }
  const e = work([row(w, reps)], ex), captured = {}
  const plain = adpResults(S, e, S.active)
  expect(adpResults(S, e, S.active, undefined, captured)).toEqual(plain)
  expect(captured.live).toMatchObject({ selected })
  if (mass != null) expect(captured.live).toMatchObject({ mass, rawEntered: selected })
  else expect(captured.live).not.toHaveProperty('mass')
})

it('inherits ADP through the existing controls, keeps other modes native and never seeds an empty load', () => {
  expect(ROUTINE_POLICIES).toContain('adp')
  expect(profileRule({})).toBe('linear')
  expect(policyFor({ id: cfg.id }, { prog: 'adp' })).toBe('adp')
  expect(policyFor({ ...cfg, id: '0652' })).toBe('linear')
  expect(open(state(), { ...cfg, id: '0652', bodyweight: false }).planned)
    .toMatchObject({ policy: 'adp', resistance: 'weighted' })
  expect(policyFor({ ...cfg, mode: 'time' })).toBe('off')
  const S = state([], { exWeights: { '2330': { w: 100 } }, stackWeights: withStack({}, '2330', [25, 50]) })
  const e = open(S, { ...cfg, warmupSets: 2, side: true })
  expect(e.target.weight).toBeNull()
  for (const set of e.sets) {
    expect(set.w).toBeNull()
    expect(set.sides.L.w).toBeNull()
    expect(set.sides.R.w).toBeNull()
  }
  expect(open(S, { ...cfg, weight: 50 }).sets[0].w).toBe(50)
})

it.each([[6,45,45], [10,50,50], [12,50,52.5], [14,55,55]])('corrects 50 kg × %i from actual work', (r, live, next) => {
  const rows = [row(50, r)]
  expect(result(rows)).toMatchObject({ live, next, hint: Math.max(8, Math.min(12, r)) })
  const S = state([prior(work(rows))])
  expect(open(S).sets.map(s => s.w)).toEqual([next, next, next, next])
})

it('caps raw correction before requiring a directional legal step', () => {
  const c = { ...cfg, inc: 1, repsMin: 10 }
  expect(result([row(100, 2)], c)).toMatchObject({ live: 70, next: 70 })
  expect(result([row(100, 20)], c)).toMatchObject({ live: 130, next: 130 })
  expect(result([row(100, 20)], c, state([], { stackWeights: withStack({}, c.id, [100, 150]) })).next).toBe(150)
})

it('compares the final kg correction at hundredths and takes the smaller increase on a tie', () => {
  const S = state([], { stackWeights: withStack({}, cfg.id, [50.1, 51.1, 53.1]) })
  // 50.1 × 1.04 = 52.104, so the recommendation is halfway between the two higher pins.
  expect(result([row(50.1, 13)], cfg, S)).toMatchObject({ live: 51.1, next: 51.1 })
})

it('requires the first ordinal, then independently keeps the highest live and next facts', () => {
  for (const bad of [row(null, 10), row(60, 0), { ...row(40, 10), done: false }, { sides: { L: row(60, 10), R: row(65, 10) } }]) {
    expect(result([bad, row(60, 15)])).toBeNull()
  }
  const rows = [{ ...row(10, 7), warmup: true }, row(50, 10), row(50, 14), row(50, 14)]
  expect(result(rows)).toMatchObject({ live: 55, next: 55 })
  expect(result([...rows, row(55, 14), row(60, 6)])).toMatchObject({ live: 60, next: 60 })
  for (const [r, live, next] of [[6, 45, 45], [10, 60, 60], [12, 60, 62.5]]) {
    expect(result([row(50, 6), row(60, r)])).toMatchObject({ live, next })
  }
  const pair = { sides: { L: row(50, 15), R: row(50, 6) } }
  expect(result([pair], { ...cfg, side: true, repsMin: 16, reps: 24 }).live).toBe(45)
})

it('withdraws live corrections on Undo and protects actual, manual and revealed values', () => {
  const S = state()
  const e = open(S, { ...cfg, weight: 50 })
  e.sets[0] = row(50, 14)
  Object.assign(e.sets[1], { repOrigin: 'revealed', r: 5 })
  Object.assign(e.sets[2], { weightOrigin: 'manual', w: 30 })
  e.sets[3] = row(60, 6)
  refreshAdp(S, e)
  expect(e.sets.map(s => s.w)).toEqual([50, 55, 30, 60])
  expect(e.sets[1].r).toBe(5)
  e.sets[0].done = false
  refreshAdp(S, e)
  expect(e.sets.map(s => s.w)).toEqual([50, 50, 30, 60])
  expect(e.sets[1].r).toBe(5)
})

it('recomputes Live and Next separately after corrections without compounding', () => {
  const rows = [row(100, 12), row(102.5, 10)]
  expect(result(rows)).toMatchObject({ live: 102.5, next: 105 })
  rows[1].r = 6
  expect(result(rows)).toMatchObject({ live: 100, next: 105 })
  rows[0].done = false
  expect(result(rows)).toBeNull()
  const actuals = [row(50, 6), row(50, 14), row(50, 14), row(55, 14), row(60, 6)]
  expect(actuals.map((_, i) => result(actuals.slice(0, i + 1)).live)).toEqual([45, 55, 55, 60, 60])
})

it('orders earned, retained seed, midpoint, conservative fallback and manual across compatible history', () => {
  const old = work([row(50, 14)])
  const S = state([prior(old)])
  const c = { ...cfg, sets: 2, weight: 30 }
  expect(open(S, c).sets[0].w).toBe(55)
  expect(open(S, c, true).sets[0].w).toBe(30)
  expect(open(S, cfg, true).sets[0].w).toBeGreaterThan(50)
  expect(open(S, { ...cfg, reps: 22 }).sets[0].w).toBeLessThan(50)
  const list = { stackWeights: withStack({}, cfg.id, [25, 30, 45]) }
  const aged = state([prior(work([row(20, 10)]), 43 * 86400000)], list)
  expect(open(aged).sets[0].w).toBe(25)
  expect(open(aged, cfg, true).sets[0].w).toBeNull()
  old.planned.policy = 'linear'
  expect(open(state([prior(old, 50 * 86400000)], list)).sets[0].w).toBe(45)
  old.noProg = true
  expect(open(state([prior(old)])).sets[0].w).toBeNull()
})

it('uses full-body resistance, directional help, confirmed zero and one step after skipping mass', () => {
  const weighted = { ...cfg, id: '0841', inc: 1 }, assisted = { ...weighted, id: '0017' }
  expect(result([row(20, 12)], weighted)).toMatchObject({ live: 20, next: 24 })
  expect(result([row(30, 12)], assisted)).toMatchObject({ live: 30, next: 28 })
  expect(result([row(0, 6)], weighted)).toMatchObject({ live: 0, next: 0 })
  expect(result([row(0, 12)], weighted)).toMatchObject({ live: 0, next: 3 })
  expect(result([row(0, 13)], weighted)).toMatchObject({ live: 3, next: 3 })
  expect(result([row(80, 10)], assisted)).toBeNull()
  const S = state([], { active: { start, mass: null, massPrompt: 'skipped' } })
  expect(result([row(30, 20)], assisted, S)).toMatchObject({ live: 29, next: 29 })
  expect(result([row(40, 20)], { ...weighted, id: '1755' })).toMatchObject({ live: 41, next: 41 })
  const e = open(state([prior(work([row(0, 10)], weighted))]), weighted)
  expect(e.sets[0].w).toBe(0)
})

const help = { ...cfg, id: '0017', repsMin: 6, reps: 10, inc: 5 }
const pins = { stackWeights: withStack({}, help.id, [5, 10, 15, 20, 25, 30, 40, 60, 80]) }
const atFloor = (sets, r = 10, w = 5) => Array.from({ length: sets }, () => ({ ...row(w, r), floor: 5 }))

it('caps assistance before the nearest-pin tie and takes one step after Skip', () => {
  const S = state([], { stackWeights: withStack({}, help.id, [5, 10, 20, 25, 30, 80]) })
  expect(result([row(30, 10)], help, S)).toMatchObject({ live: 30, next: 25 })
  expect(result([row(30, 20)], help, S)).toMatchObject({ live: 20, next: 20 })
  S.active.mass = null
  S.active.massPrompt = 'answered'
  expect(result([row(30, 20)], help, S)).toMatchObject({ live: 25, next: 25 })
})

it.each([[6, 0, 0], [10, 0, 0], [12, 0, 2.5], [14, 7.5, 7.5]])('treats zero added load × %i as weighted work', (reps, live, next) => {
  expect(result([row(0, reps)], { ...cfg, id: '0841' })).toMatchObject({ live, next })
})

it('previews the legal assistance at the latest weigh-in without replacing a frozen unknown', () => {
  const saved = { ...prior(work([row(60, 8)], help)), completedAt: Date.now() - 86400000 }
  const S = state([saved], {
    ...pins, active: null, routines: [{ id: 'r', ex: [help] }],
    bodyweight: [{ d: todayISO(), ins: [{ w: 60, at: '00:00', id: 'b' }] }],
  })
  const opening = active => buildCombinedEntries({ ...S, active }, ['r']).entries[0].sets[0].w
  expect(opening(null)).toBe(40)
  expect(opening({ start: Date.now(), mass: 60 })).toBe(40)
  expect(opening({ start: Date.now(), mass: null })).toBe(60)
})

it.each([[[], 75], [[70, 72.5, 75, 77.5, 80], 75], [[77.5, 80], null]])('uses the current legal assistance limit after a regression at a higher mass (pins %j)', (weights, expected) => {
  const c = { ...help, inc: 2.5 }
  const saved = { ...prior(work([row(77.5, 5)], c)), routineId: 'r', completedAt: Date.now() - 86400000 }
  const S = state([saved], {
    active: null, routines: [{ id: 'r', ex: [c] }], stackWeights: withStack({}, c.id, weights),
    bodyweight: [{ d: todayISO(), ins: [{ w: 77.5, at: '00:00', id: 'b' }] }],
  })
  expect([open(S, c).sets[0].w, finishCompare(S, saved)[0].next.w]).toEqual([expected, expected])
  expect(saved.entries[0].sets[0].w).toBe(77.5)
})

it('enters the floor at MIN as soon as the first pin is chosen and preserves a typed draft', () => {
  const S = state([], pins)
  const e = open(S, help)
  changeSet(S, e, 0, 'w', 5)
  expect(e.sets.map(r => r.r)).toEqual([6, 6, 6, 6])
  changeSet(S, e, 0, 'r', 14)
  changeSet(S, e, 0, 'w', 15)
  expect(e.sets.map(r => r.r)).toEqual([14, 10, 10, 10])
  changeSet(S, e, 0, 'w', 5)
  expect(e.sets.map(r => r.r)).toEqual([14, 6, 6, 6])
})

it('holds the earned goal when no easier pin exists and the lifter never leaves the floor', () => {
  const S = state([], { stackWeights: withStack({}, help.id, [5, 80, 85]) })
  expect(train(S, atFloor(4)).target.reps).toBe(7)
  expect(train(S, atFloor(1, 4)).target).toMatchObject({ weight: 5, reps: 7 })
})

function train(S, sets, c = help) {
  const e = { ...open(S, c), sets }
  const logged = buildCompletedWorkout({ ...S.active, entries: [e], d: '2026-05-01', id: String(S.active.start) }, { end: S.active.start + 100 })
  S.workouts.push(logged)
  S.active.start += 86400000
  S.active.exposureStart = S.active.start
  return open(S, c)
}

it.each([[3, 1], [3, 4], [4, 5]])('earns from MIN on immediate floor re-entry after a regression (plan %i, %i sets saved)', (sets, count) => {
  const c = { ...help, sets }
  const S = state([], { stackWeights: withStack({}, help.id, stackFromStep(5, 5, 20, true)), routines: [{ id: 'r', ex: [c] }] })
  for (let r = 6; r <= 10; r++) train(S, atFloor(sets, r), c)
  train(S, atFloor(sets + 1, 6), c)
  const earned = train(S, atFloor(sets + 1, 7), c)
  expect(earned.target).toMatchObject({ weight: 5, sets: sets + 1, reps: 8 })
  expect(changeSet(S, earned, 0, 'r', 4)).toBe(true)
  for (let i = 0; i < count; i++) expect(toggleLogged(S, earned, i)).toBe(true)
  const back = train(S, earned.sets, c)
  expect(back.target).toMatchObject({ weight: 10, sets, reps: 6 })
  expect(changeSet(S, back, 0, 'w', 5)).toBe(true)
  expect(back.sets.map(s => [s.w, s.r])).toEqual(Array(sets).fill([5, 6]))
  for (let i = 0; i < sets; i++) expect(toggleLogged(S, back, i)).toBe(true)
  const next = train(S, back.sets, c)
  const saved = { ...S.workouts.at(-1), routineId: 'r' }
  expect(finishCompare({ ...S, active: null }, saved)[0].next).toMatchObject({ w: 5, sets, r: 7 })
  expect(next.target).toMatchObject({ weight: 5, sets, reps: 7 })
})

it('keeps the floor goal when a later actual recovers the first regression', () => {
  const S = state([], pins)
  expect(train(S, atFloor(4, 6)).target.reps).toBe(7)
  const held = train(S, [...atFloor(1, 4), ...atFloor(3, 6)])
  expect(held.target).toMatchObject({ weight: 5, reps: 7 })
  expect(train(S, atFloor(4, 7)).target.reps).toBe(8)
})

it('resets the live floor goal after a heavier assistance pin, matching Finish and Start', () => {
  const S = state([], { stackWeights: withStack({}, help.id, stackFromStep(5, 5, 20, true)), routines: [{ id: 'r', ex: [help] }] })
  const e = train(S, atFloor(4, 6))
  expect(e.target).toMatchObject({ weight: 5, reps: 7 })
  changeSet(S, e, 0, 'w', 10)
  changeSet(S, e, 0, 'r', 11)
  expect(toggleLogged(S, e, 0)).toBe(true)
  expect(e.sets.map(s => [s.w, s.r])).toEqual([[10, 11], [5, 6], [5, 6], [5, 6]])
  changeSet(S, e, 1, 'r', 9, undefined, 'revealed')
  changeSet(S, e, 0, 'w', 5)
  expect(e.sets.map(s => s.r)).toEqual([11, 9, 7, 7])
  changeSet(S, e, 0, 'w', 10)
  expect(e.sets.map(s => s.r)).toEqual([11, 9, 6, 6])
  const next = train(S, e.sets)
  const saved = { ...S.workouts.at(-1), routineId: 'r' }
  expect(finishCompare({ ...S, active: null }, saved)[0]).toMatchObject({
    today: [{ w: 10, r: 11 }], next: { w: 5, r: 6, sets: 4, kind: 'up' },
  })
  expect(next.target).toMatchObject({ weight: 5, reps: 6, sets: 4 })
})

it('walks the minimum assistance goal on all prescribed rows only, then grows sets and caps at six', () => {
  const S = state([], pins)
  expect(result([row(30, 10)], help, S)).toMatchObject({ live: 30, next: 25 })
  const startFloor = train(S, [row(10, 10)])
  expect(startFloor.target).toMatchObject({ weight: 5, reps: 6, sets: 4 })
  for (const sets of [4, 5, 6]) {
    for (let r = 6; r <= 10; r++) {
      const e = train(S, atFloor(sets, r))
      const grow = r === 10 && sets < 6
      const saved = { ...S.workouts.at(-1), routineId: 'r' }
      const [{ next }] = finishCompare({ ...S, active: null, routines: [{ id: 'r', ex: [help] }] }, saved)
      expect(next).toMatchObject({ w: e.sets[0].w, r: e.sets[0].r, sets: e.sets.length })
      expect(e.target).toMatchObject({ weight: 5, reps: grow ? 6 : Math.min(10, r + 1), sets: grow ? sets + 1 : sets })
      expect(e.sets).toHaveLength(e.target.sets)
      if (sets === 6 && r === 10) expect(e.plan.why[0]).toContain('harder variation')
    }
  }
  expect(open(S, { ...help, sets: 8 }).sets).toHaveLength(8)
})

it.each([true, false])('describes six capped ADP sets in displayed reps without changing the log (side %s)', side => {
  const S = state([], pins)
  const c = { ...help, sets: 6, side, repsMin: side ? 18 : 9, reps: side ? 20 : 10 }
  const rows = () => atFloor(6, c.reps).map(s => side ? { ...s, sides: { L: row(5, 10), R: row(5, 10) } } : s)
  train(S, rows(), c)
  const e = train(S, rows(), c)
  const before = JSON.stringify(S.workouts)
  expect(e.plan).toMatchObject({ harderVariation: true, sets: 6, reps: c.reps })
  expect(e.sets).toHaveLength(6)
  for (const set of e.sets) {
    expect(set.r).toBe(c.reps)
    if (side) expect(set.sides).toMatchObject({ L: { r: 10 }, R: { r: 10 } })
  }
  const label = side ? '6 sets of 10 per side.' : '6 sets of 10.'
  expect(t(...progressionGuidance(e.plan).why)).toContain(label)
  expect(loadExplanation(e, e.sets[0], false).join(' ')).toContain(label)
  expect(t(...progressionGuidance(e.plan, true).why)).not.toMatch(/10|20/)
  expect(JSON.stringify(S.workouts)).toBe(before)
  expect(S.workouts.at(-1).entries[0].sets).toMatchObject(rows())
})

it('shows floor cap advice only for a capped plan, until the next set increase resets the goal', () => {
  const S = state([], pins)
  const six = { ...help, sets: 6, repsMin: 9 }
  const three = { ...six, sets: 3 }
  train(S, atFloor(6), six)
  const { plan } = train(S, atFloor(6), six)
  expect(plan.why[0]).toContain('harder variation')
  expect(plan.harderVariation).toBe(true)
  expect(open(S, three).target).toMatchObject({ sets: 3, reps: 10 })
  expect(open(S, three).plan.why).toBeUndefined()
  const next = train(S, atFloor(3), three)
  expect(next.target).toMatchObject({ sets: 4, reps: 9 })
  expect(open(S, six).plan.why).toBeUndefined()
})

it('holds through partial, mixed or fatigued floor days and restarts after leaving or changing floor', () => {
  const S = state([], pins)
  expect(train(S, atFloor(4)).target.reps).toBe(7)
  for (const rows of [atFloor(3), [...atFloor(3), row(10, 15)], [...atFloor(3), ...atFloor(1, 4)]]) {
    expect(train(S, rows).target).toMatchObject({ weight: 5, reps: 7 })
  }
  expect(train(S, atFloor(1, 2)).target.weight).toBeGreaterThan(5)
  expect(train(S, [row(10, 10)]).target).toMatchObject({ weight: 5, reps: 6 })
  expect(train(S, atFloor(4)).target.reps).toBe(7)
  S.stackWeights = withStack({}, help.id, [0, 5, 10, 20])
  expect(open(S, help).target).toMatchObject({ weight: 0, reps: 6 })
  expect(S.workouts.at(-1).entries[0].sets[0].w).toBe(5)
})

it('uses both limbs at zero assistance, replays corrected facts and keeps the earned hint', () => {
  const S = state()
  const c = { ...help, sets: 1, side: true, repsMin: 12, reps: 20 }
  const rows = () => [{ floor: 0, sides: { L: row(0, 11), R: row(0, 10) }, done: true, w: 0, r: 21 }]
  expect(train(S, rows(), c).target.reps).toBe(14)
  expect(train(S, rows(), c).target.reps).toBe(16)
  S.workouts[0].entries[0].sets[0].sides.L.r = 4
  expect(open(S, c).target.reps).toBe(14)
  S.workouts.splice(1)
  expect(open(S, c).target.weight).toBeGreaterThan(0)
})

it('compares only compatible first ordinals and shows the same next load Start gives, relative to the first actual', () => {
  const S = state([], { routines: [{ id: 'next', ex: [cfg] }] })
  const compare = rows => {
    const entry = { ...work(rows), rid: 'next' }
    const w = prior(entry, 0)
    w.exposureStart = start - 500
    return finishCompare({ ...S, active: null, workouts: [...S.workouts, w] }, w)[0]
  }
  S.workouts.push(prior(work([row(80, 8)], cfg, true)))
  expect(compare([row(50, 10), row(60, 6)])).toMatchObject({ last: null, trend: null, next: { w: 50, kind: 'hold' } })
  S.workouts.unshift(prior(work([row(40, 8)]), 3000))
  const today = [row(50, 10), row(60, 12)]
  const result = compare([...today, { w: 65, r: 12 }])
  const next = open(state([...S.workouts, prior(work(today), 600)]))
  expect(result.last).toEqual([{ w: 40, r: 8 }])
  expect(result.next).toMatchObject({ w: next.sets[0].w, kind: 'up', sets: 4, r: next.target.reps })
})

it('compares less assistance as harder, prints actual limbs, and shows the next earned goal at zero', () => {
  const c = { ...help, side: true, sets: 1, repsMin: 12, reps: 20 }
  const S = state([], { routines: [{ id: 'r', ex: [c] }] })
  const compare = (w, right) => {
    const entry = { ...work([{ floor: 0, sides: { L: row(w, 12), R: right }, done: right.done }], c), rid: 'r' }
    const saved = prior(entry, 0)
    saved.exposureStart = start - 20
    return finishCompare({ ...S, active: null, workouts: [saved] }, saved)[0]
  }
  expect(compare(30, row(30, 10)).next).toMatchObject({ w: 25, kind: 'up' })
  expect(compare(0, row(0, 10)).next).toMatchObject({ w: 0, r: 7, sets: 1, side: true, kind: 'hold' })
  expect(compare(0, { done: false })).toMatchObject({ today: [{ side: 'L', w: 0, r: 12 }], last: null, trend: null,
    next: { w: null, manual: true, kind: null, side: true, r: 10, sets: 1 } })
})

it.each([
  ['raised', cfg, [row(50, 14)], 55, 'up'],
  ['exact MAX', cfg, [row(50, 12)], 52.5, 'up'],
  ['regressed', cfg, [row(50, 6)], 45, 'down'],
  ['recovered', cfg, [row(50, 6), row(50, 10)], 50, 'hold'],
  ['weighted zero', { ...cfg, id: '0841' }, [row(0, 10)], 0, 'hold'],
  ['known mass', { ...cfg, id: '0841', inc: 1 }, [row(20, 12)], 24, 'up'],
  ['skipped mass', { ...cfg, id: '0841', inc: 1 }, [row(20, 12)], 21, 'up', null],
  ['new stock', cfg, [row(27, 10)], 20, 'down', 80, { stackWeights: withStack({}, cfg.id, [20, 30]) }],
])('shows the same first ordinary prescription as Start after %s', (_, c, rows, weight, kind, mass = 80, patch = {}) => {
  const plan = { ...c, warmupSets: 2 }
  const w = prior({ ...work(rows, plan), rid: 'r' }, 0, mass)
  w.exposureStart = start - 100
  const S = state([w], { ...patch, active: null, routines: [{ id: 'r', ex: [plan] }] })
  const [{ next }] = finishCompare(S, w)
  const built = open({ ...S, active: { start: start + 1, mass } }, plan)
  const first = built.sets.find(s => !s.warmup && s.phase !== 'warmup')
  expect(first.w).toBe(weight)
  expect(next).toMatchObject({ w: first.w, r: first.r, sets: built.target.sets, kind })
})

it('shows earlier compatible Last and an unchanged opening without a direction after Undo of work one', () => {
  const earlier = prior(work([row(50, 12)]))
  const w = prior({ ...work([{ ...row(60, 15), workIndex: 1 }]), rid: 'r' }, 0)
  w.exposureStart = start - 500
  const S = state([earlier, w], { active: null, routines: [{ id: 'r', ex: [cfg] }] })
  const [result] = finishCompare(S, w)
  expect(result).toMatchObject({ today: [{ w: 60, r: 15 }], last: [{ w: 50, r: 12 }], trend: null, next: { w: 52.5, kind: null } })
  expect(open({ ...S, active: { start: start + 1 } }).sets[0].w).toBe(result.next.w)
})

it('previews an accepted deload week without treating that workout as a new anchor', () => {
  const c = { ...cfg, id: '0841' }
  const S = state([prior(work([row(0, 12)], c))], { weekStart: 1, routines: [{ id: 'r', ex: [c] }] })
  addDeload(S, weekKey(todayISO(), 1))
  const e = open(S, c)
  expect(e).toMatchObject({ deload: true, noProg: true })
  const w = prior({ ...e, rid: 'r', sets: [row(0, 16)] }, 0)
  w.exposureStart = start - 500
  S.workouts.push(w)
  const [result] = finishCompare({ ...S, active: null }, w)
  const built = open({ ...S, active: { start: start + 1 } }, c)
  expect(result).toMatchObject({ today: [{ w: 0, r: 16 }], trend: null, next: { w: 0, r: 12, sets: 2, kind: null } })
  expect(built.sets.map(s => s.w)).toEqual([result.next.w, result.next.w])
})

it('does not show the original slot as Next for a different session-only target after a swap', () => {
  const S = state([], { routines: [{ id: 'r', ex: [cfg] }] })
  const extra = { ...work([row(50, 15)], { ...cfg, repsMin: 10, reps: 15 }, true), rid: 'r', sessionOnly: true }
  const swapped = { ...work([row(30, 10)], { ...cfg, id: '0025' }), rid: 'r', sessionOnly: true, swapFrom: [cfg.id] }
  const w = buildCompletedWorkout({ ...S.active, id: 'w', entries: [swapped, extra] }, { end: start + 500 })
  const summary = finishCompare({ ...S, active: null, workouts: [w] }, w)
  expect(summary[1]).toMatchObject({ id: cfg.id, today: [{ w: 50, r: 15 }], next: null })
})

it('does not award live or compatible changes for an actual weekly deload', () => {
  const S = state([prior({ ...work([row(50, 14)]), deload: true, noProg: true })])
  expect(nextPrescription(S, cfg).weight).toBeUndefined()
  const e = { ...open(S), deload: true, noProg: true }
  e.sets[0] = row(30, 12)
  refreshAdp(S, e)
  expect(e.sets[1].w).toBeNull()
})

it('shows an applied linear deload through Hide and excludes that work only from personal evidence', () => {
  const S = state([], { hideSuggestedReps: true })
  const c = { ...cfg, sets: 1, prog: 'linear' }
  for (let i = 0; i < 3; i++) train(S, [row(50, 6)], c)
  const e = open(S, c)
  expect(e.plan.kind).toBe('deload')
  expect(e.sets[0].w).toBeLessThan(50)
  expect(hiddenReps(S, e, e.sets[0])).toBe(false)
  const following = train(S, [row(e.sets[0].w, c.reps)], c)
  const saved = S.workouts.at(-1)
  expect(eligible(saved, saved.entries[0])).toBe(false)
  expect(following.plan.kind).toBe('up')
})

it('holds a confirmed weighted zero when the suggested weekly deload is accepted', () => {
  const c = { ...cfg, id: '0841' }
  const S = state([prior(work([row(0, 12)], c))], { weekStart: 1 })
  S.active.d = '2026-11-18'
  expect(open(S, c).sets[0].w).toBeGreaterThan(0)
  S.deloadCycle = { extra: ['2026-11-16'] }
  const e = open(S, c)
  expect(e).toMatchObject({ deload: true, noProg: true, target: { weight: 0, sets: 2, reps: 12 } })
  expect(e.sets.map(r => r.w)).toEqual([0, 0])
})

it.each([[0, 0], [undefined, 5], [80, 5]])('holds the least confirmed assistance on a deload after 5 and %s', (w, expected) => {
  const S = state([prior(work([row(5, 8), row(w, 9)], help))], { weekStart: 1, hideSuggestedReps: true })
  S.active.d = '2026-11-18'
  const normal = open(S, help)
  expect(hiddenReps(S, normal, normal.sets[0])).toBe(true)
  S.deloadCycle = { extra: ['2026-11-16'] }
  const e = open(S, help)
  expect(e.sets.map(s => [s.w, s.r])).toEqual([[expected, 10], [expected, 10]])
  expect(hiddenReps(S, e, e.sets[0])).toBe(false)
  expect(S.hideSuggestedReps).toBe(true)
})

it('uses complete equal-load pairs within the prescribed rows for weekly assistance', () => {
  const c = { ...help, side: true, sets: 2, repsMin: 12, reps: 20 }
  const pair = w => ({ ...row(w, 18), sides: { R: row(w, 10), L: row(w, 8) } })
  const last = prior(work([pair(5), pair(0), pair(0)], c))
  const S = state([last], { weekStart: 1, deloadCycle: { extra: ['2026-11-16'] } })
  S.active.d = '2026-11-18'
  expect(open(S, c).target.weight).toBe(0)
  last.entries[0].sets[1].sides.L.w = 10
  expect(open(S, c).target.weight).toBe(5)
})

it('cannot earn, initialize or seed from an override or a row without a planned position', () => {
  for (const patch of [{ override: true }, { sessionTarget: { id: 'target' } }]) {
    const saved = prior({ ...work([row(50, 12)]), ...patch })
    expect(open(state([saved])).target.weight).toBeNull()
  }
  const saved = prior(work([row(50, 12)]))
  delete saved.entries[0].sets[0].workIndex
  expect(open(state([saved])).target.weight).toBeNull()
  expect(finishCompare(state([saved]), saved)[0]).toMatchObject({ today: [{ w: 50, r: 12 }], last: null })
})

it('does not earn a harder pin on a hold after equipment changes', () => {
  const next = (c, rows, weights) => open(state([prior(work(rows, c))], { stackWeights: withStack({}, c.id, weights) }), c).sets[0].w
  expect(next(cfg, [row(27, 10)], [20, 30])).toBe(20)
  expect(next(cfg, [row(40, 10), row(50, 10)], [40, 52.5])).toBe(40)
  expect(next(help, [row(26, 8)], [25, 35])).toBe(35)
  expect(next(cfg, [row(27, 12)], [20, 30])).toBe(30)
  expect(next(cfg, [row(60, 15)], [20, 70])).toBe(70)
})

it('starts from the fractional midpoint across ranges without earning a compatible increase', () => {
  const S = state([prior(work([row(60, 15)], { ...cfg, reps: 15 }))])
  expect(open(S).target.weight).toBe(70)
  expect(open(S, { ...cfg, reps: 11 }).target.weight).toBe(70)
})

it.each([
  ['0841', 0, 94.3, 2.5, 4, 4, 6, { plates: { kg: { 2.5: 1 } } }],
  ['0017', 50, 77.9, 49, 6, 6, 9, { stackWeights: withStack({}, '0017', [45, 49, 50]) }],
  ['2330', 85.7, 80, 86.7, 6, 5, 8, { stackWeights: withStack({}, '2330', [85.7, 86.7]) }],
  ['2330', 86.7, 80, 86.7, 6, 5, 8, { stackWeights: withStack({}, '2330', [85.71, 86.7]) }],
  // 87.12 × 1911/1936 = 85.995, exactly halfway to the legal 86 kg endpoint.
  ['2330', 86, 80, 87.12, 4, 4, 5, { stackWeights: withStack({}, '2330', [86, 87.12]) }],
])('checks the final midpoint estimate against stock for %s, opening at %s kg', (id, expected, mass, w, r, repsMin, reps, stock) => {
  const source = { ...cfg, id, sets: 3, repsMin: r, reps: r + 4 }
  const saved = prior(work([row(w, r)], source), 1000, mass)
  const S = state([saved], { ...stock, active: { start, mass } })
  const e = open(S, { ...source, repsMin, reps })
  expect(e.sets.map(s => s.w)).toEqual([expected, expected, expected])
  expect(saved.entries[0].sets[0].w).toBe(w)
})

it('keeps a missing historical load distinct from confirmed zero on an accepted deload', () => {
  const c = { ...cfg, id: '0841', weight: 20 }
  const S = state([prior(work([row(null, 12)], c))], { weekStart: 1, deloadCycle: { extra: ['2026-11-16'] } })
  S.active.d = '2026-11-18'
  expect(open(S, c).sets.map(r => r.w)).toEqual([20, 20])
})

it('does not retroactively earn growth when the old pin becomes the floor', () => {
  const S = state([], pins)
  train(S, atFloor(4, 10).map(s => ({ ...s, floor: 0 })))
  expect(open(S, help).target).toMatchObject({ sets: 4, reps: 6, weight: 5 })
})

// Compare what was lifted, not what was pinned, across two frozen exposures.
it.each([
  ['0017', 70, 64, 8, -1], ['0017', 70, 65, 8, 0], ['0017', 70, 70, 8, 1],
  ['0015', 50, 45, 9, 1], ['0015', 50, 45, 7, -1], ['0015', 50, null, 8, null],
  ['0017', null, 64, 8, null], ['0017', null, null, 8, null],
])('Finish compares frozen mass minus pin for %s, %s → %s, %i reps', (id, from, to, r, trend) => {
  const ex = { ...help, id }, old = prior(work([row(30, 8)], ex), 1000, from)
  const now = { ...prior(work([row(25, r)], ex), 0, to), exposureStart: start - 20 }
  expect(finishCompare(state([old, now]), now)[0]).toMatchObject({
    today: [{ w: 25, r }], last: [{ w: 30, r: 8 }], trend,
  })
})

it('freezes both masses on an assisted hold without changing the prescription or inventing 0%', () => {
  const S = state([prior(work([row(30, 8)], help), 1000, 70)])
  S.active.mass = 69
  const e = open(S, help)
  expect(e.sets[0].w).toBe(30)
  const saved = JSON.parse(JSON.stringify(e)), row0 = saved.sets[0], layout = {}
  S.active.mass = 80
  expect(row0.loadReason).toMatchObject({ kind: 'adp', mass: 70, sessionMass: 69, selected: 30 })
  expect(row0.loadReason).not.toHaveProperty('change')
  const text = loadExplanation(saved, row0, true, 'kg', layout).join(' ')
  expect(layout.trend).toBe('down')
  expect(text).toMatch(/70 kg − 30 kg = 40 kg.*69 kg − 30 kg = 39 kg/)
  expect(text).not.toMatch(/%|Keep the same load/)
})
