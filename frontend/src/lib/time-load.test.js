import { describe, expect, it } from 'vitest'
import { loadExplanation } from './load-reason.ts'
import { loadChoices } from './plates.ts'
import { nextPrescription, plannedOf, policyFor } from './progression.ts'
import { buildSessionEntries } from './session-start.js'
import { backupSlotConfig } from './routine-backups.js'
import { changeSet, toggleLogged, weightLocked } from './live-logging.ts'
import { buildCompletedWorkout } from './finish-workout.ts'
import { finishCompare } from './finish-compare.js'
import { mergeStates, stampRoutines, stampWorkout } from './sync-merge.ts'

const front = { id: '0463', mode: 'time', prog: 'time-load', sec: 30, secMax: 60, inc: 5,
  sets: 2, timeLoadWeights: [0, 1, 1.25, 2, 2.5] }
const side = { ...front, id: '0715', side: true }
const logged = (cfg, goal, weight, seconds) => ({
  id: cfg.id, rid: 'r1', planned: { ...plannedOf(cfg), policy: cfg.prog },
  target: { ...cfg, sec: goal, weight },
  sets: seconds.map((sec, i) => ({ sec, w: weight, done: true, ...(cfg.side ? { side: i % 2 ? 'R' : 'L' } : {}) }))
})
const state = (cfg, ...entries) => ({
  unit: 'kg', routines: [{ id: 'r1', name: 'Core', ex: [cfg] }],
  workouts: entries.map((entry, i) => ({ id: 'w' + i, d: '2026-08-0' + (i + 1), entries: [entry] }))
})
function next(cfg, ...entries) {
  const S = state(cfg, ...entries)
  return nextPrescription(S, cfg, S.routines[0])
}

describe('Time + load', () => {
  it('requires explicit opt-in on a timed added-weight slot and uses the listed loads, not seconds', () => {
    expect(policyFor(front)).toBe('time-load')
    expect(policyFor({ ...front, prog: undefined }, { prog: 'time-load' })).toBe('off')
    expect(policyFor({ ...front, bodyweight: false })).toBe('off')
    expect(policyFor({ ...front, mode: 'reps' })).toBe('off')
    const loads = loadChoices({}, { ...front, timeLoadWeights: [1.25, 1, 1.25] })
    expect(loads.list).toEqual([0, 1, 1.25])
    expect(loads.step(1, 1)).toBe(1.25)
    expect(loads.valid(2)).toBe(false)
  })

  it.each([
    [30, [30, 30], 0, 5, 35, 0],
    [35, [42, 36], 1, 5, 40, 1],
    [40, [60, 42], 1, 3, 43, 1],
    [58, [58, 59], 1, 5, 60, 1],
    [60, [60, 60], 0, 5, 30, 1],
    [35, [61, 62], 1, 5, 30, 1.25],
    [35, [36, 34], 1, 5, 35, 1],
    [60, [60, 60], 2.5, 5, 60, 2.5],
  ])('goal %i, actual %j at %f, step %i → %i at %f', (goal, held, w, inc, sec, weight) => {
    expect(next({ ...front, inc }, logged(front, goal, w, held))).toMatchObject({ sec, weight })
  })

  it('keeps the last valid prescription on incomplete, mixed or malformed pairs, even after a hit', () => {
    const hit = logged(side, 60, 1, [60, 60, 60, 60])
    for (const change of [
      e => { e.sets[3].sec = 58 }, e => { e.sets[3].done = false }, e => e.sets.pop(),
      e => e.sets.splice(1), e => { e.sets[1].side = 'L' }, e => { delete e.sets[2].side },
      e => { e.sets[1].w = 2 }, e => { delete e.sets[0].w }, e => { e.sets[2].sec = Infinity },
      e => e.sets.forEach(s => { s.w = 1.5 }),
    ]) {
      const bad = structuredClone(hit)
      change(bad)
      expect(next(side, hit, bad)).toMatchObject({ kind: 'hold', weight: 1, sec: 60 })
    }
  })

  it('uses a common manual load, skipping warmups and bonus rows but not unchecked work', () => {
    const e = logged(front, 60, 0, [60, 60])
    e.sets.forEach(s => { s.w = 1 })
    e.sets.unshift({ phase: 'warmup', done: false })
    e.sets.push({ sec: 1, w: 2.5, done: true })
    expect(next(front, e)).toMatchObject({ sec: 30, weight: 1.25 })
    e.sets[2].done = false
    e.sets[3] = { sec: 60, w: 1, done: true }
    expect(next(front, e)).toMatchObject({ sec: 60, weight: 0 })
  })

  it('starts fresh on incompatible plans and does not advance off unstamped, excluded or borrowed data', () => {
    const e = logged(front, 60, 1, [60, 60])
    for (const edit of [{ sets: 3 }, { side: true }, { sec: 20 }, { secMax: 75 }, { timeLoadWeights: [0, 2] }]) {
      expect(next({ ...front, ...edit }, e)).toMatchObject({ sec: edit.sec ?? 30, weight: 0 })
    }
    for (const edit of [{ rid: 'r2' }, { planned: undefined }, { target: undefined }, { noProg: true }]) {
      expect(next(front, { ...e, ...edit })).toMatchObject({ sec: 30, weight: 0 })
    }
    for (const weight of [undefined, 1.25]) {
      const S = state({ ...front, weight }, logged({ ...front, prog: 'time' }, 60, 2, [60, 60]))
      const [entry] = buildSessionEntries(S, S.routines[0])
      expect(entry.sets.map(s => [s.sec, s.w])).toEqual(Array(2).fill([30, weight ?? 0]))
    }
  })

  it('keeps the slot list for warm-up rungs without counting them as work', () => {
    const cfg = { ...front, warmupSets: 2 }
    const S = state(cfg, logged(front, 60, 2, [60, 60]))
    const [entry] = buildSessionEntries(S, S.routines[0])
    expect(entry.sets.filter(s => s.phase === 'warmup')).toHaveLength(2)
    expect(entry.sets.every(s => cfg.timeLoadWeights.includes(s.w))).toBe(true)
    expect(entry.sets.slice(-2).map(s => [s.sec, s.w])).toEqual([[30, 2.5], [30, 2.5]])
  })

  it('distinguishes a zero-only list from a missing or unusable one', () => {
    const e = logged(front, 30, 0, [60, 60])
    expect(next({ ...front, timeLoadWeights: [0] }, e)).toMatchObject({ sec: 60, weight: 0 })
    for (const timeLoadWeights of [undefined, [], ['bad', -1]]) {
      const S = state({ ...front, timeLoadWeights }, e)
      const [entry] = buildSessionEntries(S, S.routines[0])
      expect(entry.plan.kind).toBe('off')
      expect(entry.planned.policy).toBeUndefined()
    }
  })

  it('uses native pair edits and Undo, limiting only live time-load entries', () => {
    const S = state(side)
    const [e] = buildSessionEntries(S, S.routines[0])
    S.active = { entries: [e] }
    expect(changeSet(S, e, 0, 'w', 1.5)).toBe(false)
    expect(changeSet(S, e, 0, 'w', 1.25)).toBe(true)
    expect(e.sets.slice(0, 2).map(s => s.w)).toEqual([1.25, 1.25])
    toggleLogged(S, e, 0)
    const resumed = JSON.parse(JSON.stringify(S))
    const [entry] = resumed.active.entries
    expect(weightLocked(entry, 1)).toBe(true)
    expect(changeSet(resumed, entry, 1, 'w', 1)).toBe(false)
    toggleLogged(resumed, entry, 0)
    expect(changeSet(resumed, entry, 1, 'w', null)).toBe(true)
    expect(entry.sets.slice(0, 2).map(s => s.w)).toEqual([0, 0])
    S.active.editingWorkoutId = 'past'
    expect(changeSet(S, e, 0, 'w', 1.5)).toBe(true)
    const native = state({ ...side, prog: 'time' })
    expect(changeSet(native, buildSessionEntries(native, native.routines[0])[0], 0, 'w', 1.5)).toBe(true)
  })

  it.each([
    [1, 60, 1.25, 30, 'up'], [1, 58, 1, 60, 'hold'], [2.5, 60, 2.5, 60, 'hold'], [0, 58, 0, 60, 'hold'],
  ])('Finish at %f, final right %i: repeated previews agree with Start after sync', (w, last, weight, sec, kind) => {
    const S = state(side, logged(side, 55, w, [55, 55, 55, 55]))
    const [e] = buildSessionEntries(S, S.routines[0])
    expect(e.sets.map(s => s.side)).toEqual(['L', 'R', 'L', 'R'])
    expect(e.target).toMatchObject({ sec: 60, weight: w, secMax: 60, sets: 2 })
    expect(e.planned).toMatchObject({ sec: 30, policy: 'time-load' })
    const start = Date.parse('2026-08-02T10:00:00Z')
    S.active = { id: 'now', routineId: 'r1', start, entries: [e] }
    for (const [i, actual] of [60, 60, 60, last].entries()) {
      expect(e.sets[i]).toMatchObject({ sec: 60, w })
      changeSet(S, e, i, 'sec', actual)
      toggleLogged(S, e, i)
    }
    const done = buildCompletedWorkout(S.active, { end: start + 300000 })
    expect(done.entries[0].sets.map(s => s.sec)).toEqual([60, 60, 60, last])
    S.workouts.push(stampWorkout(done))
    S.routines = stampRoutines([], S.routines)
    delete S.active
    for (let i = 0; i < 2; i++) {
      expect(finishCompare(S, done)[0].nextHold).toEqual({ sec, w: weight || null, kind, side: true })
    }
    const empty = { unit: 'kg', routines: [], workouts: [] }
    const copy = mergeStates(JSON.parse(JSON.stringify(S)), empty)
    expect(copy.routines[0].ex[0]).toMatchObject(side)
    expect(buildSessionEntries(copy, copy.routines[0])[0].sets.map(s => [s.sec, s.w])).toEqual(Array(4).fill([sec, weight]))
    expect(empty.routines).toEqual([])
  })
})

it.each([25, 90])('a live backup uses the whole slot time range, not its own ceiling of %is', secMax => {
  const own = { ...side, sec: 10, secMax, sets: 3, inc: 3, weight: 3, timeLoadWeights: [0, 3, 6] }
  const slot = { ...front, subs: [side.id], subCfg: { [side.id]: own } }
  const S = state(slot), saved = structuredClone(S.routines)
  const live = backupSlotConfig(slot, side.id, S, 'r1', undefined, true)
  expect(live).toMatchObject({ id: side.id, sets: 2, sec: 30, secMax: 60, side: true, prog: 'time-load', inc: 3, weight: 3, timeLoadWeights: [0, 3, 6] })
  expect(nextPrescription(S, live)).toMatchObject({ policy: 'time-load', kind: 'first', sec: 30, weight: 3 })
  expect(backupSlotConfig(live, front.id, S, 'r1', undefined, true)).toMatchObject(front)
  expect(S.routines).toEqual(saved)
})

it('refuses a live swap if the replacement cannot express the slot time target with its own policy', () => {
  const scalar = { ...side, prog: 'time', sec: 20 }
  delete scalar.secMax
  const swap = (slot, own) => backupSlotConfig({ ...slot, subs: [own.id], subCfg: { [own.id]: own } }, own.id, state(slot), 'r1', undefined, true)
  expect(swap(front, scalar)).toBeNull()
  expect(swap(scalar, front)).toBeNull()
  expect(swap({ ...front, secMax: 25 }, side)).toBeNull()
  expect(swap(front, { ...side, bodyweight: false })).toBeNull()
})

it.each([
  [front, null, 'baseline', 0, 30], [front, [30, 30], 'full time', 1, 35],
  [front, [60, 60], 'Heavier load', 1.25, 30], [side, [60, 60, 60, 60], 'Heavier load', 1.25, 30],
  [side, [60, 60, 60, 25], 'Targets stay', 1, 30],
])('freezes the actual timed load reason in editable rows (%j, %j)', (cfg, seconds, why, w, sec) => {
  const S = seconds ? state(cfg, logged(cfg, 30, 1, seconds)) : state(cfg)
  const [e] = buildSessionEntries(S, S.routines[0])
  expect(e.sets[0]).toMatchObject({ sec, w })
  expect(e.sets[0].loadReason?.kind).toBe('time-load')
  const resumed = JSON.parse(JSON.stringify(e)), result = loadExplanation(resumed, resumed.sets[0], true).join(' ')
  expect(result).toContain(why)
  expect(result).toContain(w + ' kg')
  expect(result).not.toMatch(/%|reps/i)
  if (cfg.side) expect(e.sets.map(s => !!s.loadReason)).toEqual([true, false, true, false])
})
it('distinguishes all holds at the equipment cap from incomplete/mixed work', () => {
  const e = logged(front, 60, 2.5, [60, 60])
  for (const mixed of [false, true]) {
    if (mixed) e.sets[1].w = 1
    const S = state(front, e), [built] = buildSessionEntries(S, S.routines[0])
    const text = loadExplanation(built, built.sets[0], true).join(' ')
    expect(text).toContain(mixed ? 'Targets stay' : 'No heavier option is available')
    if (mixed) expect(text).not.toMatch(/Every set|full time|heavier/i)
  }
})
