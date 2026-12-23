import { expect, it } from 'vitest'
import type { Entry, RoutineSlot, SetRow, State, Workout } from '../types/model.ts'
import type { LoadChoice, Side } from '../types/training.ts'
import { buildSessionEntries, refreshAfterMass } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { changeSet, toggleLogged } from './live-logging.ts'
import { refreshAdp } from './adp.ts'
import { loadBasisFor, loadChoices } from './plates.ts'
import { EXIDX } from './exercises.ts'
import { goLighter } from './daily-form.js'
import { outboundState, stateJson } from './state-json.js'
import { copyRowAt } from './history/row-edit.ts'
import { loadExplanation } from './load-reason.ts'
import { recordCompletion } from './supersetFlow.js'

const day = 86400000
const start = Date.parse('2026-11-16T12:00:00Z')
const cfg = { id: '2330', repsMin: 8, reps: 12, sets: 4, prog: 'adp', inc: 2.5 }
const assisted = { ...cfg, id: '0017', repsMin: 6, reps: 10, inc: 5 }
const own = { warmup: 'own', warmupRows: [50, 75].map(wp => ({ wp, r: 5 })) }
const stack = (step = 2.5) => ({ weights: Array.from({ length: 1 + 95 / step }, (_, i) => 5 + i * step) })
const done = (w: number, r: number): SetRow => ({ w, r, done: true })
const equipment = { '2330': stack(), '0189': stack(), '0017': stack(5) }

function open(ex: RoutineSlot = cfg, workouts: Workout[] = [], patch: Partial<State> = {}, mass: number | null = 80) {
  const routine = { id: 'r', name: 'Test', ex: [ex] }
  const active: Workout = { id: 'a', d: '2026-11-16', start, exposureStart: start, mass, routineId: 'r', entries: [] }
  const S: State = { unit: 'kg', workouts, routines: [routine], active, stackWeights: equipment, ...patch }
  active.entries = buildSessionEntries(S, routine)
  const e = active.entries[0]!
  return { S, active, e }
}

function saved(sets: SetRow[], ex: RoutineSlot = cfg, days = 1, mass: number | null = 80): Workout {
  const { e } = open(ex)
  const at = start - days * day
  return { id: String(at), d: new Date(at).toISOString().slice(0, 10), start: at - 3600000, completedAt: at, mass,
    routineId: 'r', entries: [{ ...e, sets: sets.map((row, workIndex) => ({ workIndex, ...row })) }] }
}

function log(S: State, e: Entry, i: number, r: number, side?: Side) {
  expect(changeSet(S, e, i, 'r', r, side)).toBe(true)
  expect(toggleLogged(S, e, i, side)).toBe(true)
}

it.each([[50, 6, 46, 45, 45], [50, 10, null, 50, 50], [50, 12, 52, 50, 52.5], [50, 14, 54, 55, 55], [25, 6, 23, 22.5, 22.5]])(
  'keeps separate live and next choices after %i × %i', (w, r, raw, live, next) => {
    const { S, e } = open()
    expect(e.sets[0]).toMatchObject({ w: null, loadReason: { kind: 'missing', cause: 'history' } })
    changeSet(S, e, 0, 'w', w)
    expect(e.sets[1]!.loadReason).toEqual({ kind: 'inherit', set: 1, selected: w })
    log(S, e, 0, r)
    const reason = e.sets[1]!.loadReason!
    expect(reason).toMatchObject({ kind: 'adp', source: { set: 1, w, r }, min: 8, max: 12, selected: live })
    expect(reason.target).toBe(r === 12 ? undefined : raw ?? undefined)
    const earlier = saved([done(w, r)], cfg, 56)
    const again = open(cfg, [earlier]).e
    expect(again.openingReason).toMatchObject({ kind: 'adp', source: { d: earlier.d, set: 1, w, r }, selected: next })
    expect(again.openingReason!.target).toBe(raw ?? undefined)
    expect(again.sets.every(row => row.w === next)).toBe(true)
  })

it('keeps the capped calculation, actual equal-distance alternative and strict smaller change', () => {
  const ex = { ...cfg, repsMin: 10 }
  const r = open(ex, [saved([done(62.5, 2)], ex)]).e.openingReason
  expect(r).toMatchObject({ target: 43.75, change: -0.3, choice: 'direction', selected: 45, tie: 42.5 })
  for (const [w, reps, choice] of [[5, 6, 'minimum'], [100, 14, 'maximum']] as const) {
    expect(open(cfg, [saved([done(w, reps)])]).e.openingReason).toMatchObject({ choice, selected: w })
  }
  const loads = loadChoices({ stackWeights: { '2330': { weights: [20, 22.5] } } }, cfg)
  const pick: LoadChoice = {}
  expect(loads.nearest(21.5, undefined, 0, pick)).toBe(22.5)
  expect(pick).toEqual({ choice: 'nearest', target: 21.5 })
  expect(loads.conservative(21.5, pick)).toBe(20)
  expect(pick.choice).toBe('down')
  const noRack = open(cfg, [saved([done(50, 6)])], { stackWeights: {} })
  expect(noRack.e.openingReason).toMatchObject({ inc: 2.5, choice: 'direction', target: 46, selected: 45 })
})

it('explains the accepted percentage, numerical rounding and equipment decision in order', () => {
  const workout = saved([done(67.5, 15)])
  const plain = open(cfg, [workout], { stackWeights: { '2330': { weights: [67.5, 75, 77.5] } } }).e
  const tie = open(cfg, [saved([done(50.1, 13)])], { stackWeights: { '2330': { weights: [50.1, 51.1, 53.1] } } }).e
  const postsCfg = { ...cfg, id: '5784' }
  const posts = open(postsCfg, [saved([done(20, 13)], postsCfg)], { loadKind: { '5784': { kind: 'balanced' } } }).e
  for (const hide of [true, false]) {
    const why = (e: Entry) => loadExplanation(e, e.sets[0]!, hide).join(' ')
    expect(why(plain)).toMatch(/67\.5 kg.*\+12%.*67\.5 kg × 1\.12 = 75\.6 kg.*75 kg total is closest in the required direction/)
    expect(why(plain)).not.toMatch(/Rounded to|equally close/)
    expect(why(tie)).toMatch(/\+4%.*52\.104 kg.*Rounded to 52\.10 kg.*51\.1 kg.*53\.1 kg.*smaller change/)
    expect(why(posts)).toMatch(/20\.8 kg.*Weight step.*1\.25 kg.*21\.25 kg of added plates in total/)
  }
})

it('retains the frozen body mass, resisting load and entered target rather than using a later weigh-in', () => {
  const original = saved([done(30, 10)], assisted, 1, 80)
  const { S, e } = open(assisted, [original], {}, 70)
  expect(e.sets[0]!.loadReason).toMatchObject({ mass: 80, rawEntered: 28, selected: 25 })
  const reopened = JSON.parse(stateJson(S)).active.entries[0] as Entry
  const belt = { ...cfg, id: '0841' }
  const weighted = open(belt, [saved([done(20, 13)], belt, 1, 80)], {}, 70).e
  for (const hide of [true, false]) {
    expect(loadExplanation(reopened, reopened.sets[0]!, hide).join(' ')).toMatch(/80 kg − 30 kg = 50 kg.*\+4%.*50 kg × 1\.04 = 52 kg.*80 kg − 52 kg = 28 kg of assistance.*25 kg.*5 kg less assistance/)
    expect(loadExplanation(weighted, weighted.sets[0]!, hide).join(' ')).toMatch(/80 kg \+ 20 kg = 100 kg.*100 kg × 1\.04 = 104 kg.*104 kg − 80 kg = 24 kg added/)
  }
  expect(JSON.stringify(outboundState(S))).not.toContain('rawEntered')
})

it.each([[70, 'down'], [75, 'same'], [80, 'up'], [null, undefined]] as const)(
  'compares actual frozen resistance across workouts at %s kg without coloring a contrary or unknown target', (mass, expected) => {
    const belt = { ...cfg, id: '0841' }
    for (const [exercise, logged] of [[assisted, done(30, 10)], [belt, done(20, 13)]] as const) {
      const { active, S, e } = open(exercise, [saved([logged], exercise, 1, 80)], {}, mass)
      const row = e.sets[0]!
      expect(row.w).toBe(25)
      expect(row.loadReason).toMatchObject({ kind: 'adp', mass: 80 })
      if (mass != null) expect(row.loadReason).toMatchObject({ sessionMass: mass })
      // Change today's stored reading after the fact. A completed row must not change with it.
      log(S, e, 0, 9)
      expect(e.sets[0]!.done).toBe(true)
      active.mass = 82
      const old = JSON.parse(stateJson(S)).active.entries[0]
      const layout: NonNullable<Parameters<typeof loadExplanation>[4]> = {}
      const text = loadExplanation(old, old.sets[0], true, 'kg', layout).join(' ')
      expect(layout.trend).toBe(expected)
      expect(layout.formula != null).toBe(expected === 'up')
      if (mass === 70) expect(text).toContain(exercise === assisted ? '70 kg − 25 kg = 45 kg' : '70 kg + 25 kg = 95 kg')
      expect(text).toContain(exercise === assisted ? '5 kg less assistance.' : '20 kg added → 25 kg added')
      expect(text).not.toMatch(/82 kg|makes this set (harder|easier)/)
    }
  })

it('keeps the actual winner through fatigue and equal ties, replacing it on a same-number replay', () => {
  const { S, e } = open({ ...cfg, weight: 50 })
  log(S, e, 0, 14)
  const first = structuredClone(e.sets[1]!.loadReason)
  expect(first).toMatchObject({ source: { set: 1, r: 14 }, selected: 55 })
  log(S, e, 1, 6)
  expect(e.sets[2]!.loadReason).toEqual(first)
  changeSet(S, e, 1, 'r', 10)
  expect(e.sets[2]!.loadReason).toEqual(first)
  changeSet(S, e, 0, 'r', 10)
  expect(e.sets[2]!.loadReason).toMatchObject({ source: { set: 2, w: 55, r: 10 }, selected: 55 })
  changeSet(S, e, 1, 'r', 14)
  expect(e.sets[2]!.loadReason).toMatchObject({ source: { set: 2 }, selected: 60 })
  expect(e.sets[1]!.loadReason).toEqual(first)
  toggleLogged(S, e, 0)
  expect(e.sets[2]!.loadReason).toEqual({ kind: 'plan', selected: 50 })
  expect(e.sets[1]!.loadReason).toEqual(first)
  log(S, e, 0, 6)
  toggleLogged(S, e, 1)
  expect(e.sets[1]!.loadReason).toMatchObject({ source: { set: 1, r: 6 }, selected: 45 })
})

it('uses the original work index after an incomplete Finish and never consults a later anchor', () => {
  const p = saved([done(50, 10), { ...done(50, 14), workIndex: 3 }])
  expect(open(cfg, [p]).e.openingReason).toMatchObject({ source: { set: 4, d: p.d }, selected: 55 })
  p.entries[0]!.sets.shift()
  expect(open(cfg, [p]).e.openingReason).toMatchObject({ kind: 'missing' })
})

it('converts only the recent observations that actually contribute to the opening estimate', () => {
  const next = { ...cfg, repsMin: 7, reps: 10 }
  const valid = saved([done(50, 12)], cfg, 42)
  const { e } = open(next, [valid])
  expect(e.openingReason).toMatchObject({ kind: 'estimate', midpoint: 8.5, target: 54.83, selected: 55,
    inputs: [{ d: valid.d, set: 1, w: 50, r: 12 }] })
  if (e.openingReason?.kind === 'estimate') expect(e.openingReason.estimate).toBeCloseTo(54.8311, 3)
  const logs = [4, 3, 2, 1].map(i => saved([done(i === 4 ? 80 : 20, i === 4 ? 12 : 999)], cfg, i))
  expect(open(next, logs).e.openingReason).toMatchObject({ kind: 'fallback', w: 20, d: logs[3]!.d, selected: 20 })
  expect(open(next, logs, { stackWeights: { '2330': { weights: [25, 30] } } }).e.sets[0]).toMatchObject({
    w: null, loadReason: { kind: 'fallback', w: 20, selected: null, choice: 'down' },
  })
  logs[2] = saved([done(50, 12)], cfg, 2)
  expect(open(next, logs).e.openingReason).toMatchObject({ kind: 'estimate', inputs: [{ d: logs[2].d }], selected: 55 })
})

it.each([[10, 15, 'Left'], [15, 10, 'Right'], [14, 14, null]] as const)(
  'attributes a paired opening to reps only for an in-window estimate (L%i R%i)', (left, right, side) => {
    const ex = { ...cfg, id: '0189', side: true, repsMin: 16, reps: 24 }
    const pair = { ...done(50, left + right), sides: { L: done(50, left), R: done(50, right) } }
    const load = (days: number) => open(ex, [saved([pair], { ...ex, repsMin: 18, reps: 30 }, days)]).e
    const old = load(57), recent = load(17)
    expect(old.openingReason).toMatchObject({ kind: 'fallback', set: 1, w: 50, selected: 50 })
    expect(old.openingReason).not.toHaveProperty('side')
    expect(recent.openingReason).toMatchObject({ kind: 'estimate', selected: side ? 50 : 55 })
    for (const hide of [false, true]) {
      const fallback = loadExplanation(old, old.sets[0]!, hide).join(' ')
      expect(fallback).toMatch(/2026.*Set 1.*50 kg per side.*latest load/)
      expect(fallback).not.toMatch(/Weaker|Left|Right|reps/)
      const estimate = loadExplanation(recent, recent.sets[0]!, hide).join(' ')
      if (side) expect(estimate).toContain('Weaker side · ' + side + ' · 50 kg per side × 10 reps')
      else expect(estimate).not.toContain('Weaker side')
    }
  })

it.each(['L', 'R'] as const)('protects the pair from the first completed %s limb and reports only a unique weaker side', first => {
  const other = first === 'L' ? 'R' : 'L'
  const { S, e } = open({ ...cfg, id: '0189', side: true, repsMin: 16, reps: 24, weight: 50 })
  expect(e.loadBasis).toBe('side')
  log(S, e, 0, 6, first)
  expect(changeSet(S, e, 0, 'w', 45, other)).toBe(false)
  expect(e.sets[1]!.loadReason).toEqual(e.openingReason)
  log(S, e, 0, 10, other)
  expect(e.sets[1]!.loadReason).toMatchObject({ source: { side: first, w: 50, r: 6 }, selected: 45 })
  changeSet(S, e, 0, 'r', 10, first)
  expect(e.sets[1]!.loadReason).toMatchObject({ source: { w: 50, r: 10 }, selected: 50 })
  expect(e.sets[1]!.loadReason).not.toHaveProperty('source.side')
  expect(e.sets[1]!.sides?.L).not.toHaveProperty('loadReason')
})

it('keeps recommendations separate from manual corrections across reload, projection, copy and Finish', () => {
  const { S, e } = open({ ...cfg, weight: 50 })
  log(S, e, 0, 14)
  const why = structuredClone(e.sets[1]!.loadReason)
  expect(changeSet(S, e, 1, 'w', 53)).toBe(false)
  changeSet(S, e, 1, 'w', 52.5)
  changeSet(S, e, 1, 'w', 60)
  log(S, e, 1, 10)
  changeSet(S, e, 1, 'w', 57.5)
  const savedState: State = JSON.parse(stateJson(S))
  const a = savedState.active!
  const row = a.entries[0]!.sets[1]!
  expect(row).toMatchObject({ w: 57.5, weightOrigin: 'manual', loadReason: why })
  expect(copyRowAt([row], 0)[1]).not.toHaveProperty('loadReason')
  const finished = buildCompletedWorkout(a, { end: start + 60000 })
  for (const value of [finished, outboundState(savedState), e.target, e.planned]) {
    expect(JSON.stringify(value)).not.toMatch(/loadReason|loadBasis|openingReason/)
  }
  expect(finished.entries[0]!.sets[1]).toMatchObject({ w: 57.5, r: 10, workIndex: 1 })
  expect(row.loadReason).toEqual(why)
})

it('retains the actual two previous suggestions and their separate equipment adjustments on one parent', () => {
  const ex = { ...cfg, id: '0189', side: true, repsMin: 16, reps: 24, prog: 'off' }
  const prior = saved([{ ...done(26, 20), sides: { L: done(22, 10), R: done(26, 10) } }], ex)
  const { e } = open(ex, [prior], { startFrom: 'last' })
  const row = e.sets[0]!
  expect(row.sides).toMatchObject({ L: { w: 20 }, R: { w: 25 } })
  expect(JSON.stringify(row.sides)).not.toContain('loadReason')
  expect(row.loadReason).toMatchObject({ kind: 'last', left: { target: 22, selected: 20, choice: 'down' },
    right: { target: 26, selected: 25, choice: 'down' } })
  const text = loadExplanation(e, row, true).join(' ')
  expect(text).toMatch(/Left.*22 kg.*20 kg.*Right.*26 kg.*25 kg/)
  expect(text).not.toMatch(/Weaker|8–12|16–24/)
})

it('distinguishes assistance steps after Skip, calculated changes with mass and weighted added loads', () => {
  for (const mass of [50, 70, 80]) {
    const { S, e } = open(assisted, [], {}, mass)
    expect(loadChoices(S, assisted).list!.at(-1)).toBe(mass - 5)
    for (const w of [0, 12.5, mass, mass + 5]) expect(changeSet(S, e, 0, 'w', w)).toBe(false)
    expect(e.loadBasis).toBe('assistance')
  }
  const p = saved([done(30, 10)], assisted)
  const a = open(assisted, [p]).e.openingReason
  expect(a).toMatchObject({ source: { w: 30 }, change: 0.04, target: 28, selected: 25 })
  p.mass = null
  const skipped = open(assisted, [p], {}, null).e.openingReason
  expect(skipped).toMatchObject({ choice: 'step', selected: 25 })
  expect(skipped).not.toHaveProperty('change')
  const afterSkip = open(assisted, [p], {}, null).e
  expect(loadExplanation(afterSkip, afterSkip.sets[0]!, false).join(' ')).toMatch(/Body weight unavailable.*One available step/)
  for (const id of ['1027', '2749', '3235']) {
    const other = { ...assisted, id }
    const e = open(other, [saved([done(30, 11)], other, 1, null)], {}, null).e
    const text = loadExplanation(e, e.sets[0]!, false).join(' ')
    expect(text).toContain('One available step')
    expect(text).not.toMatch(/Body weight|%/)
  }
  const belt = { ...cfg, id: '0841' }
  expect(open(belt, [saved([done(20, 12)], belt)]).e.openingReason).toMatchObject({ target: 24 })
  const zero = open(belt, [saved([done(0, 6)], belt)], { plates: { kg: { 1: 1, 1.25: 1 } } })
  expect(loadChoices(zero.S, belt).list?.slice(0, 4)).toEqual([0, 1, 1.25, 2])
  expect(zero.e.sets[0]).toMatchObject({ w: 0, loadReason: { choice: 'minimum', selected: 0 } })
  expect(zero.e.openingReason).not.toHaveProperty('floorGoal')
})

it('does not invent a single starting weight for a median of weighted-bodyweight sets', () => {
  const belt = { ...cfg, id: '0841' }
  const latest = saved([done(30, 10)], belt, 1, 80), older = saved([done(10, 10)], belt, 2, 80)
  const { e } = open({ ...belt, repsMin: 6, reps: 10 }, [older, latest], {}, 80)
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 25, loadReason: { kind: 'estimate', inputs: [{ w: 30 }, { w: 10 }], target: 25.04, selected: 25 } })
  for (const hide of [false, true]) {
    const text = loadExplanation(e, row, hide).join(' ')
    expect(text).toMatch(/30 kg added.*10 kg added.*Median.*25\.04159.*25 kg added/)
    expect(text).not.toContain('→')
  }
})

it('shows a reduction range only when the estimate uses less assistance than every pin', () => {
  const prior = { ...assisted, repsMin: 8, reps: 12 }
  const { e } = open(assisted, [saved([done(35, 16)], prior, 2), saved([done(30, 15)], prior)])
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 20, loadReason: { kind: 'estimate', target: 21.2, selected: 20 } })
  for (const hide of [false, true]) {
    const text = loadExplanation(e, row, hide).join(' ')
    expect(text).toMatch(/30 kg of assistance.*35 kg of assistance.*20 kg of assistance.*10–15 kg less assistance\./)
    if (hide) expect(text).not.toMatch(/middle|6–10|8 reps/)
    expect(text).toContain('Rounded to 21.20 kg of assistance')
  }
})

it('makes no harder claim when the selected pin lies between the contributing pins', () => {
  const prior = { ...assisted, repsMin: 8, reps: 12 }
  const { e } = open(assisted, [saved([done(35, 8)], prior, 2), saved([done(20, 8)], prior)])
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 25, loadReason: { kind: 'estimate', target: 27.5, selected: 25, tie: 30 } })
  for (const hide of [false, true]) expect(loadExplanation(e, row, hide).join(' ')).not.toContain('harder')
})

it('compares an estimate only with assistance shared by its contributing sets', () => {
  const prior = { ...assisted, repsMin: 8, reps: 12 }
  const history = [2, 1].map(days => saved([done(30, 14)], prior, days))
  const { e } = open(assisted, history)
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 20, loadReason: { kind: 'estimate', inputs: [{ w: 30 }, { w: 30 }] } })
  for (const hide of [true, false]) {
    const text = loadExplanation(e, row, hide).join(' ')
    expect(text).toMatch(/30 kg of assistance.*30 kg of assistance.*20 kg of assistance.*10 kg less assistance\./)
    if (hide) expect(text).not.toMatch(/middle|6–10|8 reps|%/)
  }
  const varied = open(assisted, [history[0]!, saved([done(20, 8)], prior)]).e
  expect(varied.sets[0]!.w).toBe(20)
  expect(loadExplanation(varied, varied.sets[0]!, true).join(' ')).not.toContain('harder')
  const newerHigh = open(assisted, [saved([done(20, 8)], prior, 2), history[1]!]).e
  expect(newerHigh.sets[0]).toMatchObject({ w: 20, loadReason: { kind: 'estimate', inputs: [{ w: 30 }, { w: 20 }] } })
  expect(loadExplanation(newerHigh, newerHigh.sets[0]!, false).join(' ')).not.toContain('harder')
})

it.each([2, 3])('retains a common assistance reference from %i workouts through override and reopen', n => {
  const prior = { ...assisted, repsMin: 8, reps: 12 }
  const history = Array.from({ length: n }, (_, i) => saved([done(30, 15)], prior, n - i))
  const { S, e } = open(assisted, history)
  expect(e.sets[0]).toMatchObject({ w: 20, loadReason: { kind: 'estimate', target: 19.05, selected: 20 } })
  expect(changeSet(S, e, 0, 'w', 25)).toBe(true)
  log(S, e, 0, 9)
  const reopened: Entry = JSON.parse(stateJson(S)).active.entries[0]
  for (const hide of [true, false]) {
    const text = loadExplanation(reopened, reopened.sets[0]!, hide).join(' ')
    expect(text).toMatch(/25 kg of assistance manually.*original suggestion was 20 kg.*10 kg less assistance\./)
    expect(text.match(/30 kg of assistance/g)).toHaveLength(n)
    if (hide) expect(text).not.toMatch(/middle|8 reps|6–10|%/)
  }
})

it('compares count warm-ups with logged assistance only and freezes the decision on manual entry', () => {
  const { S, e } = open({ ...assisted, weight: 30, warmupSets: 2 })
  const why = (entry: Entry, i: number, hide = false) => loadExplanation(entry, entry.sets[i]!, hide).join(' ')
  expect(why(e, 0)).not.toContain('harder') // The 60 kg starting point is virtual.
  expect(why(e, 1)).not.toContain('harder')
  log(S, e, 0, 5)
  expect(e.sets[1]).toMatchObject({ w: 40, loadReason: { from: 45, w: 30, target: 37.5, selected: 40 } })
  for (const hide of [true, false]) expect(why(e, 1, hide)).toMatch(/45 kg.*30 kg.*37\.5 kg.*40 kg.*5 kg less assistance makes this set harder/)
  expect(changeSet(S, e, 1, 'w', 35)).toBe(true)
  log(S, e, 1, 5)
  expect(toggleLogged(S, e, 0)).toBe(true)
  expect(changeSet(S, e, 0, 'w', 55)).toBe(true)
  log(S, e, 0, 6)
  const reopened: Entry = JSON.parse(stateJson(S)).active.entries[0]
  expect(why(reopened, 1, true)).toMatch(/35 kg of assistance manually.*original suggestion was 40 kg.*5 kg less assistance makes this set harder/)
  expect(JSON.stringify(outboundState(S))).not.toContain('loggedFrom')
})

it.each([{ warmupSets: 2 }, own])('compares the next assisted warm-up with the corrected pin (%j)', ramp => {
  const { S, e } = open({ ...assisted, ...ramp, weight: 40 })
  const why = (hide: boolean) => loadExplanation(e, e.sets[1]!, hide).join(' ')
  expect(e.sets.slice(0, 3).map(s => s.w)).toEqual([60, 50, 40])
  expect(why(false)).not.toContain('harder')
  log(S, e, 0, 5)
  expect(why(false)).toContain('10 kg less assistance makes this set harder')
  expect(changeSet(S, e, 0, 'w', 45)).toBe(true)
  for (const hide of [true, false]) {
    expect(why(hide)).toMatch(/Previous set.*45 kg of assistance.*50 kg of assistance/)
    expect(why(hide)).not.toMatch(/less assistance|harder/)
  }
  expect(changeSet(S, e, 0, 'w', 55)).toBe(true)
  expect(why(true)).toMatch(/55 kg of assistance.*5 kg less assistance makes this set harder/)
  expect(toggleLogged(S, e, 0)).toBe(true)
  expect(why(true)).not.toMatch(/Previous set|harder/)
  log(S, e, 0, 5)
  log(S, e, 1, 5)
  const frozen = why(false)
  expect(changeSet(S, e, 0, 'w', 45)).toBe(true)
  const reopened: Entry = JSON.parse(stateJson(S)).active.entries[0]
  expect(reopened.sets.slice(0, 3).map(s => s.w)).toEqual([45, 50, 40])
  expect(loadExplanation(reopened, reopened.sets[1]!, false).join(' ')).toBe(frozen)
})

it.each([0, 45])('retains a work rest override of %i while applying the late mass to untouched assistance', restSec => {
  const prior = saved([done(55, 8)], { ...cfg, id: '0017' }, 35)
  const ex = { ...assisted, sets: 2, warmup: 'own', warmupRows: [50, 75, 90].map(wp => ({ wp, r: 5 })) }
  const { S, e, active } = open(ex, [prior], {}, null)
  expect(e.sets[3]!.w).toBe(55)
  e.sets[3]!.restSec = restSec
  active.mass = 70
  refreshAfterMass(S, e)
  const restored: Entry = JSON.parse(stateJson(S)).active.entries[0]
  expect(restored.sets.map(s => s.w)).toEqual([65, 60, 50, 45, 45])
  expect(restored.sets[3]).toMatchObject({ restSec, loadReason: { kind: 'estimate', selected: 45 } })
  expect(loadExplanation(restored, restored.sets[3]!, false).join(' ')).not.toContain('Body weight unavailable')
})

it.each([[69, 'down'], [71, 'up'], [null, undefined]] as const)(
  'freezes the reason for an untouched assisted hold when the mass answer is %s', (mass, expected) => {
    const prior = saved([done(30, 8)], assisted, 1, 70)
    const { S, active, e } = open(assisted, [prior], {}, null)
    active.mass = mass
    active.massPrompt = 'answered'
    refreshAfterMass(S, e)
    const restored: Entry = JSON.parse(stateJson(S)).active.entries[0]
    const row = restored.sets[0]!
    const layout: NonNullable<Parameters<typeof loadExplanation>[4]> = {}
    const text = loadExplanation(restored, row, true, 'kg', layout).join(' ')
    expect(row.w).toBe(30)
    expect(layout.trend).toBe(expected)
    if (mass == null) expect(text).not.toContain('This workout')
    else expect(text).toContain(`${mass} kg − 30 kg = ${mass - 30} kg`)
  },
)

it.each(['manual', 'completed'] as const)('preserves the %s assisted first row on a late weigh-in', state => {
  const { S, active, e } = open(assisted, [saved([done(30, 8)], assisted, 1, 70)], {}, null)
  if (state === 'manual') expect(changeSet(S, e, 0, 'w', 25)).toBe(true)
  else log(S, e, 0, 8)
  const before = structuredClone(e.sets[0])
  active.mass = 69
  active.massPrompt = 'answered'
  refreshAfterMass(S, e)
  expect(e.sets[0]).toEqual(before)
})

it.each([50, 70])('keeps only genuine assisted alternatives after a late %i kg weigh-in', mass => {
  const prior = saved([done(55, 18)], assisted)
  const history = structuredClone(prior)
  const { S, e, active } = open(assisted, [prior], {}, null)
  expect(e.sets[0]).toMatchObject({ w: 50, loadReason: { target: 47.5, tie: 45 } })
  active.mass = mass
  refreshAfterMass(S, e)
  const row = e.sets[0]!
  const text = loadExplanation(e, row, false).join(' ')
  if (mass === 50) {
    expect(row.w).toBe(45)
    expect(text).toMatch(/50 kg of assistance.*45 kg of assistance/)
    expect(text).not.toMatch(/47\.5|equally close|30%/)
  } else {
    expect(row.w).toBe(50)
    expect(text).toMatch(/47\.5 kg.*50 kg.*45 kg.*equally close/)
  }
  expect(loadExplanation(e, row, true).join(' ')).not.toMatch(/6–10|6 reps|10 reps/)
  expect(prior).toEqual(history)
})

it('drops a now-ineligible tie even when the selected pin does not change', () => {
  const { S, e, active } = open(assisted, [saved([done(40, 1)], assisted, 1, 77.5)], {}, null)
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 45, loadReason: { target: 47.5, tie: 50 } })
  active.mass = 50
  refreshAfterMass(S, e)
  expect(row.w).toBe(45)
  expect(loadExplanation(e, row, false).join(' ')).not.toContain('equally close')
})

it('replaces a provisional 75 kg after the late mass answer removes the last non-harder option', () => {
  const p = saved([done(75, 12)], { ...cfg, id: '0017' }, 56)
  const { e, S, active } = open(assisted, [p], {}, null)
  expect(e.sets[0]!.loadReason).toMatchObject({ kind: 'fallback', selected: 75 })
  active.mass = 75
  refreshAfterMass(S, e)
  expect(e.sets[0]).toMatchObject({ w: null, loadReason: { kind: 'fallback', selected: null, d: p.d } })
  expect(e.openingReason).toEqual(e.sets[0]!.loadReason)
  expect(e.sets[0]!.loadReason).not.toHaveProperty('change')
})

it('keeps a floor rep goal separate from a load change', () => {
  const p = saved(Array.from({ length: 4 }, () => ({ ...done(5, 6), floor: 5 })), assisted)
  const e = open(assisted, [p]).e
  expect(e.sets[0]!.loadReason).toMatchObject({ kind: 'adp', selected: 5, floorGoal: 7, floorSets: 4 })
  expect(e.target).toMatchObject({ weight: 5, reps: 7 })
  expect(loadExplanation(e, e.sets[0]!, false).join(' ')).toMatch(/4 sets × 6 reps.*Every set met its goal.*4 sets × 7 reps/)
  expect(loadExplanation(e, e.sets[0]!, true).join(' ')).not.toMatch(/4 sets|7 reps|6–10|%/)
  p.entries[0]!.sets[2]!.r = 5
  const held = open(assisted, [p]).e
  expect(held.target?.reps).toBe(6)
  expect(loadExplanation(held, held.sets[0]!, false).join(' ')).toContain('until every set meets its goal')
  const capped = { ...assisted, reps: 6, sets: 6 }
  const ceiling = open(capped, [saved(Array.from({ length: 6 }, () => ({ ...done(5, 6), floor: 5 })), capped)]).e
  expect(loadExplanation(ceiling, ceiling.sets[0]!, false).join(' ')).toContain('harder variation')
  expect(loadExplanation(ceiling, ceiling.sets[0]!, true).join(' ')).not.toMatch(/6 sets|variation|10 reps/)
})

it('keeps late mass, two independent profiles and reopened evidence separate', () => {
  const prior = saved([done(30, 10)], assisted)
  const ex = { ...assisted, reps: 12 }
  const first = open(ex, [prior], { hideSuggestedReps: true }, null)
  const second = open(ex, [structuredClone(prior)], { hideSuggestedReps: false, stackWeights: { '0017': { weights: [10, 20, 30] } } }, 70)
  const original = stateJson(first.S)
  const row = first.e.sets[0]!
  expect(row.loadReason).toMatchObject({ kind: 'fallback', massMissing: true, selected: 30 })
  expect(loadExplanation(first.e, row, true).join(' ')).toContain('Body weight unavailable')
  expect(second.e.sets[0]!.loadReason).toMatchObject({ kind: 'estimate', midpoint: 9, selected: 20 })
  changeSet(second.S, second.e, 0, 'w', 10)
  log(second.S, second.e, 0, 14)
  expect(stateJson(first.S)).toEqual(original)
  const restored: State = JSON.parse(original)
  const e = restored.active!.entries[0]!
  restored.active!.mass = 80
  refreshAfterMass(restored, e)
  expect(e.sets[0]!.loadReason).toMatchObject({ kind: 'estimate', selected: 30 })
  expect(loadExplanation(e, e.sets[0]!, true).join(' ')).not.toMatch(/unavailable|9 reps|middle/)
  expect(row.loadReason).toMatchObject({ kind: 'fallback', massMissing: true })
})

it('keeps the automatic calculation historical after a manual warm-up edit', () => {
  const { S, e } = open({ ...cfg, ...own, weight: 55 })
  expect(e.sets[0]!.w).toBe(27.5)
  const untouched = loadExplanation(e, e.sets[1]!, false)
  expect(untouched.join(' ')).toMatch(/Warm up with 75%.*55 kg/)
  expect(changeSet(S, e, 0, 'w', 30)).toBe(true)
  const before = stateJson(S)
  for (const entry of [e, JSON.parse(before).active.entries[0] as Entry]) {
    expect(entry.sets[0]!.w).toBe(30)
    const text = loadExplanation(entry, entry.sets[0]!, false).join(' ')
    expect(text).toMatch(/30 kg total manually.*original suggestion was 27\.5 kg total.*50%.*55 kg/)
    expect(text).not.toMatch(/Warm up with|Target 27\.5/)
    expect(loadExplanation(entry, entry.sets[1]!, false)).toEqual(untouched)
  }
  expect(stateJson(S)).toBe(before)
})

it('keeps the original inverse calculation without directing a new pin after an edit', () => {
  const { S, e } = open({ ...assisted, ...own, weight: 40 })
  expect(changeSet(S, e, 0, 'w', 55)).toBe(true)
  const text = loadExplanation(e, e.sets[0]!, true).join(' ')
  expect(text).toMatch(/55 kg of assistance manually.*original suggestion was 60 kg.*40 kg of assistance \+50%/)
  expect(text).not.toMatch(/more help|Target 60/)
})

it('keeps the rung calculation with the row through collapse, notes, rep edits and a new work reference', () => {
  const { S, e } = open({ ...cfg, ...own, weight: 15 })
  expect(e.sets[0]!.loadReason).toMatchObject({ kind: 'ramp', pct: 50, w: 15, target: 7.5, selected: 7.5 })
  expect(e.sets[1]!.loadReason).toMatchObject({ pct: 75, target: 11.25, choice: 'down', selected: 10 })
  e.sets[1]!.note = 'keep'
  changeSet(S, e, 1, 'r', 4)
  changeSet(S, e, 2, 'w', 7.5)
  expect(e.sets[0]).toMatchObject({ note: 'keep', r: 4, w: 5, loadReason: { kind: 'ramp', w: 7.5, pct: 75, target: 5.63, selected: 5 } })
  expect(e.sets[1]).toMatchObject({ w: 7.5, weightOrigin: 'manual', loadReason: { kind: 'plan', selected: 15 } })
})

it.each(['automatic', 'manual', 'completed'])('refreshes only dependent open count warm-ups on assisted Undo (%s)', mode => {
  const { S, e } = open({ ...assisted, weight: 40, warmupSets: 2 })
  const pins = () => e.sets.slice(0, 3).map(row => row.w)
  log(S, e, 0, 7)
  expect(changeSet(S, e, 2, 'w', 25)).toBe(true)
  expect(pins()).toEqual([60, 45, 25])
  if (mode === 'manual') expect(changeSet(S, e, 1, 'w', 45)).toBe(true)
  if (mode === 'completed') log(S, e, 1, 4)
  const second = structuredClone(e.sets[1])
  expect(toggleLogged(S, e, 0)).toBe(true)
  expect(pins()).toEqual([40, mode === 'automatic' ? 35 : 45, 25])
  expect(e.sets[0]).toMatchObject({ done: false, r: 7 })
  if (mode === 'automatic') expect(e.sets[1]!.loadReason).toMatchObject({ from: 40, w: 25, selected: 35 })
  else expect(e.sets[1]).toEqual(second)
})

it('keeps logged assisted warm-ups until Undo, then uses the new inverse percentage', () => {
  const { e, S } = open({ ...assisted, ...own, weight: 30 })
  const why = structuredClone(e.sets[0]!.loadReason)
  expect(why).toMatchObject({ kind: 'ramp', w: 30, pct: 50, inverse: true, target: 45, selected: 45 })
  expect(e.sets[1]!.loadReason).toMatchObject({ pct: 75, target: 37.5, selected: 40, choice: 'up' })
  log(S, e, 0, 5)
  changeSet(S, e, 2, 'w', 50)
  expect(e.sets[0]!.loadReason).toEqual(why)
  toggleLogged(S, e, 0)
  expect(e.sets[0]!.loadReason).toMatchObject({ w: 50, pct: 50, target: 75, selected: 75 })
})

it.each([false, true])('withdraws an illegal automatic pin with blank work only after the final Undo (paired %s)', side => {
  const { e, S, active } = open({ ...assisted, ...own, side }, [], {}, null)
  const limb = side ? 'R' : undefined
  expect(changeSet(S, e, 0, 'w', 60, limb)).toBe(true)
  expect(e.sets[0]).toMatchObject({ w: 90, loadReason: { pct: 50, target: 90, selected: 90 } })
  log(S, e, 0, 9, limb)
  if (side) log(S, e, 0, 7, 'L')
  expect(changeSet(S, e, 1, 'w', 85, limb)).toBe(true)
  log(S, e, 1, 6, limb)
  expect(changeSet(S, e, 2, 'w', null, limb)).toBe(true)
  active.mass = 80
  refreshAfterMass(S, e)
  expect(e.sets[0]).toMatchObject({ done: true, w: 90, loadReason: { selected: 90 } })
  if (side) {
    expect(toggleLogged(S, e, 0, 'L')).toBe(true)
    expect(e.sets[0]!.sides!.R).toMatchObject({ done: true, w: 90, r: 9 })
  }
  expect(toggleLogged(S, e, 0, limb)).toBe(true)
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: null, done: false })
  expect(loadExplanation(e, row, true)).toEqual(['The working weight is missing.'])
  if (side) expect(row.sides).toMatchObject({ L: { w: null, r: 7 }, R: { w: null, r: 9 } })
  else expect(row.r).toBe(9)
  expect(toggleLogged(S, e, 1, limb)).toBe(true)
  expect(e.sets[1]).toMatchObject({ w: 85, weightOrigin: 'manual' })
  expect(changeSet(S, e, 2, 'w', 50, limb)).toBe(true)
  expect(e.sets[0]).toMatchObject({ w: 75, loadReason: { pct: 50, target: 75, selected: 75 } })
  expect(e.sets[1]!.w).toBe(85)
})

it.each([
  { id: '0025', rung: { wb: true, r: 5 }, initial: 20, manual: 25, source: 'Bar only' },
  { id: '0841', rung: { wp: 0, r: 5 }, initial: 0, manual: 5, source: 'No extra weight was prescribed.' },
])('keeps the manual $id warm-up and its original source through completion and reopen', ({ id, rung, initial, manual, source }) => {
  const { S, e } = open({ ...cfg, id, weight: 30, warmup: 'own', warmupRows: [rung] })
  const reason = structuredClone(e.sets[0]!.loadReason)
  expect(reason?.selected).toBe(initial)
  const check = (ex: Entry, w: number) => {
    const row = ex.sets[0]!
    expect(row.w).toBe(w)
    expect(row.loadReason).toEqual(reason)
    for (const hide of [true, false]) {
      const text = loadExplanation(ex, row, hide).join(' ')
      expect(text).toContain('You entered ' + w + ' kg')
      expect(text).toContain('The original suggestion was ' + initial + ' kg')
      expect(text).toContain(source)
    }
  }
  expect(changeSet(S, e, 0, 'w', manual)).toBe(true)
  check(e, manual)
  const corrected = manual + 2.5
  expect(changeSet(S, e, 0, 'w', corrected)).toBe(true)
  log(S, e, 0, 5)
  check(e, corrected)
  check(JSON.parse(stateJson(S)).active.entries[0], corrected)
})

it('does not cite a previous positive warm-up target when the current Smith load is zero', () => {
  const { S, e } = open({ ...cfg, id: '0764', weight: 40, warmupSets: 2 }, [], {
    barWeights: { '0764': 0 }, plates: { kg: { 1.25: 2, 2.5: 1, 5: 1, 10: 1, 15: 1, 20: 2, 25: 1 } }
  })
  const why = (entry: Entry, i: number) => loadExplanation(entry, entry.sets[i]!, false).join(' ')
  log(S, e, 0, 5)
  const logged = why(e, 0), openRamp = why(e, 1)
  expect(openRamp).toContain('40 kg')
  expect(changeSet(S, e, 2, 'w', null)).toBe(true)
  expect(e.sets[2]!.w).toBeNull()
  expect(why(e, 1)).toBe(openRamp)
  expect(changeSet(S, e, 2, 'w', 0)).toBe(true)
  for (const entry of [e, JSON.parse(stateJson(S)).active.entries[0] as Entry]) {
    expect(entry.sets.slice(0, 3).map(s => s.w)).toEqual([20, 30, 0])
    expect(why(entry, 0)).toBe(logged)
    expect(why(entry, 1)).toBe('The reason for this weight is unavailable.')
  }
  expect(changeSet(S, e, 2, 'w', 50)).toBe(true)
  expect(why(e, 1)).toContain('50 kg')
  expect(changeSet(S, e, 1, 'w', 25)).toBe(true)
  const manual = why(e, 1)
  expect(changeSet(S, e, 2, 'w', 0)).toBe(true)
  expect(why(e, 1)).toBe(manual)
})

it('explains a count warm-up capped at work after logging 25 kg and lowering work to 20', () => {
  const { S, e } = open({ ...cfg, weight: 50, warmupSets: 2 })
  log(S, e, 0, 5)
  expect(changeSet(S, e, 2, 'w', 20)).toBe(true)
  const reopened: Entry = JSON.parse(stateJson(S)).active.entries[0]
  expect(reopened.sets[0]).toMatchObject({ done: true, w: 25, r: 5 })
  expect(reopened.sets[1]).toMatchObject({ w: 20, loadReason: { from: 25, workLimit: true, w: 20, selected: 20 } })
  for (const hidden of [true, false]) {
    const text = loadExplanation(reopened, reopened.sets[1]!, hidden).join(' ')
    expect(text).toMatch(/last warm-up used 25 kg.*work sets at 20 kg.*harder/)
    expect(text).not.toMatch(/Halfway|%|reps|assistance/)
  }
  expect(changeSet(S, e, 2, 'w', 35)).toBe(true)
  expect(e.sets[1]!.w).toBe(30)
  expect(loadExplanation(e, e.sets[1]!, true).join(' ')).toMatch(/Halfway.*25 kg.*35 kg.*30 kg/)
})

it.each([45, 35])('limits an assisted count warm-up after logging %i kg and raising work to 50', from => {
  const { S, e } = open({ ...assisted, weight: 30, warmupSets: 2 })
  expect(e.sets[0]!.w).toBe(45)
  if (from !== 45) expect(changeSet(S, e, 0, 'w', from)).toBe(true)
  log(S, e, 0, 5)
  expect(changeSet(S, e, 2, 'w', 50)).toBe(true)
  expect(e.sets.slice(0, 3).map(row => row.w)).toEqual([from, 50, 50])
  const reopened: Entry = JSON.parse(stateJson(S)).active.entries[0]
  const row = reopened.sets[1]!
  expect(row.loadReason).toMatchObject({ kind: 'ramp', from, inverse: true, workLimit: true, w: 50, target: 50, selected: 50 })
  const text = loadExplanation(reopened, row, true).join(' ')
  expect(text).not.toMatch(/Halfway|%/)
  expect(text).toContain(from + ' kg of assistance')
  expect(text).toMatch(/50 kg of assistance.*harder/)
  expect(changeSet(S, e, 0, 'w', 60)).toBe(true)
  const corrected = loadExplanation(e, e.sets[1]!, true).join(' ')
  expect(corrected).toMatch(/Previous set.*60 kg of assistance.*50 kg of assistance.*10 kg less assistance/)
  expect(corrected).not.toContain('last warm-up used')
  expect(changeSet(S, e, 0, 'w', from)).toBe(true)
  // With the same previous warm-up, a lower working pin uses the real midpoint again.
  expect(changeSet(S, e, 2, 'w', 30)).toBe(true)
  const next = e.sets[1]!
  expect(next.loadReason).not.toHaveProperty('workLimit')
  expect(next.loadReason?.target).toBe((from + 30) / 2)
  expect(loadExplanation(e, next, false).join(' ')).toMatch(/Halfway.*30 kg of assistance.*above the target/)
  expect(loadExplanation(e, next, true).join(' ').includes('5 kg less assistance')).toBe(from === 45)
})

it('does not explain a cleared working load as the previous assisted suggestion', () => {
  const { S, e, active } = open(assisted, [saved([done(55, 18)], assisted)], {}, null)
  expect(e.sets[0]).toMatchObject({ w: 50, loadReason: { kind: 'adp', selected: 50 } })
  expect(changeSet(S, e, 0, 'w', null)).toBe(true)
  active.mass = 50
  refreshAfterMass(S, e)
  expect(e.sets[0]!.w).toBeNull()
  expect(loadExplanation(e, e.sets[0]!, false)).toEqual(['The reason for this weight is unavailable.'])
  expect(loadExplanation(e, e.sets[1]!, false)).toEqual(['The weight for set 1 is blank.'])
  expect(changeSet(S, e, 0, 'w', 35)).toBe(true)
  expect(loadExplanation(e, e.sets[0]!, true).join(' ')).toContain('35 kg of assistance manually')
})

it.each(['adp', 'off'])('identifies the cleared source of an inherited %s load', prog => {
  const { S, e } = open({ ...cfg, prog, weight: 50 })
  expect(changeSet(S, e, 0, 'w', null)).toBe(true)
  for (const row of e.sets.slice(1)) {
    expect(row.w == null).toBe(true)
    expect(row.loadReason).toEqual({ kind: 'inherit', set: 1, selected: null })
    expect(loadExplanation(e, row, true)).toEqual(['The weight for set 1 is blank.'])
  }
  expect(changeSet(S, e, 0, 'w', 45)).toBe(true)
  for (const row of e.sets.slice(1)) {
    expect(row.w).toBe(45)
    expect(loadExplanation(e, row, false).join(' ')).toMatch(/manual entry from set 1.*45 kg/)
  }
})

it('keeps an unknown inherited source distinct from a failed equipment selection', () => {
  const { e } = open()
  const blank = { kind: 'inherit', set: 0, selected: null } as const
  const blocked = { ...blank, set: 1, target: 20, choice: 'nearest' } as const
  for (const loadReason of [blank, { ...blocked, choice: undefined }, { ...blocked, target: undefined }]) {
    expect(loadExplanation(e, { loadReason }, false)).toEqual(['The reason for this weight is unavailable.'])
  }
  expect(loadExplanation(e, { loadReason: blocked }, false)).toEqual(['No suitable weight is available.'])
})

it('tracks the half-gap, fixed-bar minimum, plate conventions and replacement override', () => {
  const { S, e } = open({ ...cfg, weight: 50, warmupSets: 2 })
  expect(e.sets[1]!.loadReason).toMatchObject({ kind: 'ramp', w: 50, from: 25, selected: 37.5 })
  goLighter(S, 'load')
  expect(e.sets[2]!.loadReason).toMatchObject({ kind: 'lighter', w: 50, pct: -10, selected: 45 })
  const bars = open({ ...cfg, ...own, id: '0025', weight: 30 }, [], { stackWeights: { '0025': { weights: [10, 15, 25, 30] } } })
  expect(bars.e.sets[0]!.loadReason).toMatchObject({ w: 30, pct: 50, selected: 15 })
  const bare = open({ ...cfg, ...own, warmupRows: [{ wb: true, r: 5 }], id: '0025', weight: 30 }, [],
    { stackWeights: { '0025': { weights: [10, 15, 20, 25, 30] } } }).e
  expect(loadExplanation(bare, bare.sets[0]!, false).join(' ')).toMatch(/Bar only.*20 kg/)
  const smith = Object.values(EXIDX).find(x => x.eq === 'smith machine')!.id
  expect(loadBasisFor({ barWeights: { [smith]: 0 } }, { id: smith })).toBe('plates')
  expect(loadBasisFor({ barWeights: { '0025': 20 } }, { id: '0025' })).toBe('system')
  expect(loadBasisFor({}, { id: '0294' })).toBe('each')
  expect(loadBasisFor({}, cfg)).toBe('total')
})

it('distinguishes row-specific history, confirmed, session and weekly overrides', () => {
  const p = saved([done(50, 10), done(45, 9)])
  const last = open({ ...cfg, prog: 'off' }, [p]).e
  expect(last.sets[1]!.loadReason).toMatchObject({ kind: 'last', set: 2, w: 45, d: p.d })
  const confirmed = open({ ...cfg, prog: 'linear' }, [], { exWeights: { '2330': { w: 51 } } })
  expect(confirmed.e.sets[0]!.loadReason).toMatchObject({ kind: 'confirmed', target: 51, selected: 50, choice: 'down' })
  const target = { rid: 'r', d: '2026-11-16', unit: 'kg', ex: [{ id: '2330', rows: [{ w: 35, r: 10 }] }] }
  const replacement = open(cfg, [p], { sessionTargets: { t: target } }).e
  expect(replacement.sets[0]!.loadReason).toEqual({ kind: 'session', selected: 35 })
  expect(replacement.openingReason).toBeUndefined()
  const deload = open(cfg, [p], { weekStart: 1, deloadCycle: { extra: ['2026-11-16'] } }).e
  expect(deload.deload).toBe(true)
  expect(deload.sets[0]!.loadReason).toMatchObject({ kind: 'weekly', d: p.d, w: 50, selected: 50 })
})

it.each([[12, 30.55, 30], [13, 31.25, 30], [14, 32.02, 32.5]])(
  'rounds the Undulating light-day target before choosing a pin after 40 kg × %i', (reps, target, selected) => {
    const ex = { ...cfg, prog: 'undulating', reps: 15, sets: 1 }
    const prior = saved([done(40, reps)], ex)
    prior.entries[0]!.target!.dup = 1
    const history = structuredClone(prior)
    // 40 × 13 gives a max of 57.3; for 23 reps + 2 in reserve, 31.2545… ties at 31.25.
    const { S, e } = open(ex, [prior])
    expect(e.sets[0]).toMatchObject({ w: selected, loadReason: { rule: 'undulating', target, selected } })
    expect(e.sets[0]!.loadReason!.tie).toBe(reps === 13 ? 32.5 : undefined)
    expect(changeSet(S, e, 0, 'w', 35)).toBe(true)
    expect(changeSet(S, e, 0, 'w', 31.25)).toBe(false)
    expect(e.sets[0]!.w).toBe(35)
    expect(prior).toEqual(history)
  })

it('records the native criterion that kept or moved the load without changing the prescription', () => {
  for (const [prog, reps, rule, w] of [
    ['linear', [12, 12], 'all', 52.5], ['linear', [12, 10], 'pending', 50], ['greyskull', [12, 24], 'double', 55],
    ['double', [9, 10], 'reps', 50], ['steady', [9, 9], 'reps', 50], ['triple', [12, 12], 'sets', 50],
    ['density', [12, 12], 'shorter', 50], ['ladder', [8, 8], 'ladder', 50], ['undulating', [10, 10], 'undulating', null],
  ] as const) {
    const ex = { ...cfg, prog, sets: 2, setsMax: 3, restSec: 90 }
    const p = saved(reps.map(r => done(50, r)), ex)
    const e = open(ex, [p]).e
    expect(e.sets[0]!.loadReason, prog).toMatchObject({ kind: 'native', rule, policy: prog, d: p.d, w: 50, selected: e.sets[0]!.w })
    if (w != null) expect(e.sets[0]!.w, prog).toBe(w)
  }
  const linear = { ...cfg, prog: 'linear', sets: 2, weight: 50 }
  const misses = [3, 2, 1].map(d => saved([done(50, 6), done(50, 6)], linear, d))
  expect(open(linear, misses).e.sets[0]!.loadReason).toMatchObject({ rule: 'epley', stalls: 3 })
  expect(open({ ...linear, reps: 15 }, misses).e.sets[0]!.loadReason).toMatchObject({ rule: 'restart' })
})

it.each([true, false])('explains the effective density rest without changing the prescription (Off %s)', off => {
  const ex = { id: '2330', prog: 'density', reps: 10, sets: 2, weight: 50, ...(off ? { restOff: true } : { restSec: 75 }) }
  const { S, e } = open(ex, [saved([done(50, 10), done(50, 10)], ex)], { restSec: 90 })
  const row = e.sets[0]!
  expect(row).toMatchObject({ w: 50, loadReason: { rule: 'shorter', rest: off ? 75 : 60 } })
  expect(e.plan).toMatchObject({ rest: off ? 75 : 60, weight: 50 })
  for (const hide of [true, false]) {
    const text = loadExplanation(e, row, hide).join(' ')
    expect(text).toContain(off ? 'Every set met its goal. · No timer' : '15s less rest: 60s')
    expect(text).not.toContain(off ? '75s' : 'No timer')
    if (hide) expect(text).not.toContain('10 reps')
  }
  row.done = true
  expect(recordCompletion(S, 0, 0, null)?.seconds).toBe(off ? 0 : 60)
})

it('identifies the last-row criterion in triple progression and the shortest successful density rest', () => {
  const triple = { ...cfg, prog: 'triple', sets: 2, setsMax: 3, weight: 50 }
  const p = saved([done(50, 12), done(50, 12), done(50, 9)], triple)
  Object.assign(p.entries[0]!.target!, { rowReps: [12, 12, 8], sets: 3 })
  const e = open(triple, [p]).e
  expect(e.target?.rowReps).toEqual([12, 12, 10])
  expect(loadExplanation(e, e.sets[2]!, false).join(' ')).toMatch(/Target 8 reps.*Last set.*9 reps.*10 reps on the last set/)
  expect(loadExplanation(e, e.sets[2]!, true).join(' ')).not.toMatch(/8|9|10|12/)
  for (const [reps, expected] of [
    [[12, 12, 7], /Set 3.*7 reps.*Target 8 reps/],
    [[12, 11, 8], /Set 2.*11 reps.*Target 12 reps/],
  ] as const) {
    p.entries[0]!.sets.forEach((s, i) => { s.r = reps[i] })
    const held = open(triple, [p]).e
    const visible = loadExplanation(held, held.sets[0]!, false).join(' ')
    expect(visible).toMatch(expected)
    expect(visible).toContain('until every set')
    expect(loadExplanation(held, held.sets[0]!, true).join(' ')).not.toMatch(/7 reps|8 reps|11 reps|12 reps/)
  }
  const density = { ...cfg, prog: 'density', sets: 2, restSec: 90, restMin: 45 }
  const last = saved([done(50, 12), done(50, 12)], density)
  last.entries[0]!.target!.restSec = 45
  const raised = open(density, [last]).e
  expect(raised.target?.restSec).toBe(90)
  expect(raised.sets[0]!.loadReason).toMatchObject({ rule: 'density', rest: 45, selected: 52.5 })
  expect(loadExplanation(raised, raised.sets[0]!, false).join(' ')).toMatch(/shortest rest.*45 s.*52.5 kg/)
})

it('explains the positive deload limit while zero remains selectable on a plates-only Smith', () => {
  const ex = { id: '0764', weight: 2.5, prog: 'linear', sets: 2, reps: 10 }
  const misses = [3, 2, 1].map(d => saved([done(2.5, 7), done(2.5, 8)], ex, d))
  const { S, e } = open(ex, misses, { barWeights: { '0764': 0 },
    plates: { kg: { 1.25: 2, 2.5: 1, 5: 1, 10: 1, 15: 1, 20: 2, 25: 1 } } })
  expect(loadChoices(S, ex).step(2.5, -1)).toBe(0)
  expect(e.sets[0]).toMatchObject({ w: 2.5, loadReason: { rule: 'epley', choice: 'hold' } })
  const text = loadExplanation(e, e.sets[0]!, false).join(' ')
  expect(text).toContain('No lighter load above 0 kg is available for a deload.')
  expect(text).toContain('2.5 kg of added plates in total')
})

it('distinguishes an Epley fallback below one step from a real equipment minimum', () => {
  const ex = { id: '2330', weight: 1, inc: 2.5, prog: 'linear', sets: 2, reps: 10 }
  const { e } = open(ex, [3, 2, 1].map(d => saved([done(1, 7), done(1, 8)], ex, d)), { stackWeights: {} })
  expect(e.sets[0]!.w).toBe(1)
  const text = loadExplanation(e, e.sets[0]!, false).join(' ')
  expect(text).toMatch(/No lighter step.*1 kg/)
  expect(text).not.toContain('minimum')
})

it('explains the heavier Epley tiebreak only for equal errors and rep changes', () => {
  const ex = { id: '2330', weight: 37.5, inc: 2.5, prog: 'linear', sets: 2, reps: 10 }
  const misses = [3, 2, 1].map(d => saved([done(37.5, 7), done(37.5, 8)], ex, d))
  const { e } = open(ex, misses)
  const row = e.sets[0]!
  expect(row.w).toBe(35)
  expect(row.loadReason).toMatchObject({ rule: 'epley', max: 45, target: 33.75, choice: 'epley', selected: 35, tie: 32.5 })
  expect(loadExplanation(e, row, false).join(' ')).toMatch(/33\.75 kg.*35 kg total gives the closest strength estimate.*32\.5 kg total was equally close. The heavier option won/)
  const { deload, ...unmarked } = e
  expect(deload).toBe(true)
  expect(loadExplanation(e, row, true).join(' ')).toMatch(/Epley 1RM target.*-10%.*45 kg/)
  const hidden = loadExplanation(unmarked, row, true).join(' ')
  expect(hidden).not.toMatch(/45 kg|10 reps|[0-9] reps was equally/)
  expect(hidden).toMatch(/-10%.*33\.75 kg.*35 kg/)
})

it('explains an Epley tie resolved by fewer rep changes before comparing weights', () => {
  const ex = { ...cfg, weight: 52.5, prog: 'double', sets: 2 }
  const { e } = open(ex, [3, 2, 1].map(d => saved([done(52.5, 6), done(52.5, 6)], ex, d)))
  const row = e.sets[0]!
  expect(row.w).toBe(47.5)
  expect(row.loadReason).toMatchObject({ rule: 'epley', max: 66.2, reps: 12, tie: 52.5, tieReps: 8 })
  const text = loadExplanation(e, row, false).join(' ')
  expect(text).toMatch(/47\.5 kg total.*52\.5 kg total × 8 reps was equally close.*closer to the planned rep count/)
  expect(text).not.toMatch(/heavier option|lower value/)
  expect(loadExplanation({ ...e, deload: false }, row, true).join(' ')).not.toMatch(/8 reps|12 reps|[0-9] reps was equally/)
})

it('explains the Greyskull ceiling and keeps a double change separate from the configured increment', () => {
  const ex = { ...cfg, prog: 'greyskull', sets: 2 }
  const { e } = open(ex, [saved([done(97.5, 12), done(97.5, 24)], ex)])
  expect(e.sets[0]!.w).toBe(100)
  expect(loadExplanation(e, e.sets[0]!, false).join(' ')).toMatch(/twice the target.*100 kg total is the maximum/)
  expect(loadExplanation(e, e.sets[0]!, true).join(' ')).not.toMatch(/twice|double|12 reps|24 reps/)
  const help = { ...ex, id: '0017', inc: 5 }
  const next = open(help, [saved([done(30, 12), done(30, 24)], help)]).e
  expect(loadExplanation(next, next.sets[0]!, false).join(' ')).toMatch(/20 kg of assistance.*Weight step.*5 kg.*10 kg less assistance/)
})

it('limits the triple deload comparison to strictly lighter choices', () => {
  const ex = { ...cfg, prog: 'triple', sets: 2, setsMax: 3, weight: 50 }
  const misses = [3, 2, 1].map(d => {
    const p = saved([done(50, 6), done(50, 6)], ex, d)
    Object.assign(p.entries[0]!.target!, { reps: 12, rowReps: [12, 12] })
    return p
  })
  const { e } = open(ex, misses)
  expect(e.sets[0]!.w).toBe(47.5)
  expect(loadExplanation(e, e.sets[0]!, false).join(' ')).toMatch(/49\.74 kg.*47\.5 kg total is the closest lighter option/)
})

it('reports the actual opposite tiebreaks on a 33.75 kg deload', () => {
  for (const [prog, w, label] of [['triple', 32.5, 'lower value'], ['greyskull', 35, 'heavier option']] as const) {
    const ex = { ...cfg, prog, repsMin: 10, sets: 2, weight: 37.5 }
    const { e } = open(ex, [3, 2, 1].map(d => saved([done(37.5, 6), done(37.5, 6)], ex, d)))
    expect(e.sets[0]!.w).toBe(w)
    expect(loadExplanation(e, e.sets[0]!, false).join(' ')).toContain('equally close. The ' + label + ' won.')
  }
})

it('retains an optional paired timed load without claiming a duration increase chose it', () => {
  const ex = { id: '0463', mode: 'time', sec: 30, sets: 2, prog: 'time', side: true }
  const { S, e } = open(ex)
  expect(e.sets[0]!.loadReason).toEqual({ kind: 'optional', selected: 0 })
  expect(e.sets[1]!.loadReason).toBeUndefined()
  changeSet(S, e, 1, 'w', 12.25)
  expect(e.sets[2]!.loadReason).toEqual({ kind: 'inherit', set: 1, selected: 12.25 })
  const p = saved(e.sets.map(row => ({ ...row, done: true })), ex)
  const later = open(ex, [p], { startFrom: 'last' }).e
  expect(later.sets[0]!.loadReason).toMatchObject({ kind: 'last', d: p.d, w: 12.25 })
  expect(later.sets[1]!.loadReason).toBeUndefined()
  expect(later.sets[0]!.sec).toBeGreaterThan(30)
  refreshAdp(S, e)
  expect(e.sets[0]!.w).toBe(12.25)
})
