// @vitest-environment happy-dom
import { LANGS, DERIVED_LOCALES } from './lib/i18n-core.ts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { swapActiveWorkoutExercise, swapActiveWorkoutToBackup } from './sheets.jsx'
import { buildCombinedEntries } from './lib/session-merge.js'
import { refreshAfterMass } from './lib/session-start.js'
import { buildCompletedWorkout } from './lib/finish-workout.ts'
import { EXDB } from './lib/exercises.ts'
import { hiddenReps } from './lib/live-logging.ts'
import { eligible } from './lib/work-evidence.ts'
import { DEF, useStore } from './store/useStore.js'
import { bindAuto, useUI } from './store/useUI.js'

const clone = value => JSON.parse(JSON.stringify(value))
const ids = EXDB.slice(0, 3).map(exercise => exercise.id)
const mounted = []

function renderTop() {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}

function entry(id, done = false) {
  return {
    id,
    target: { mode: 'reps', sets: 1, reps: 5, weight: 40, bodyweight: false },
    sets: [{ w: 40, r: 5, done }]
  }
}

function installActive() {
  const S = clone(DEF)
  S.active = {
    id: 'swap-test', d: '2026-08-27', start: Date.now(), routineId: null,
    name: 'Swap test', bw: null, cur: 1,
    entries: [entry(ids[0]), entry(ids[0]), entry(ids[1])]
  }
  useStore.setState({ S, user: null })
}

function submitSwap(index, exercise, config) {
  swapActiveWorkoutExercise(index)
  const picker = useUI.getState().sheets.at(-1)
  const pickerView = picker.render(picker.close)
  act(() => pickerView.props.onPick(exercise))
  const confirm = useUI.getState().sheets.at(-1)
  if (confirm && confirm !== picker) act(() => { useUI.getState().closeSheet(confirm.id); confirm.render(() => {}).props.onConfirm() })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  localStorage.clear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], timer: null, work: null })
  installActive()
})

afterEach(() => {
  act(() => { mounted.splice(0).forEach(root => root.unmount()) })
  useUI.getState().stopRest()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('active exercise swap sheet flow', () => {
  it.each(['standalone', 'keep', 'detach'])('a saved workout inserts beside logged work only after confirmation (%s)', disposition => {
    const grouped = disposition !== 'standalone'
    useStore.getState().update(s => {
      s.active.editingWorkoutId = 'saved'
      s.active.entries = [{ ...entry(ids[0], true), rid: 'r', noProg: true }, entry(ids[1])]
      if (grouped) s.active.entries.forEach(e => { e.sg = 'pair' })
    })
    const before = useStore.getState().S.active
    swapActiveWorkoutExercise(0)
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(() => {}).props.onPick(EXDB[2], true))
    expect(useStore.getState().S.active).toBe(before)
    const confirm = renderTop()
    const label = grouped ? disposition === 'keep' ? 'Keep replacement in this group' : 'Insert after this group' : 'Continue'
    act(() => [...confirm.querySelectorAll('button')].find(b => b.textContent.trim() === label).click())
    const { entries } = useStore.getState().S.active
    expect(entries[0]).toEqual(before.entries[0])
    expect(entries).toHaveLength(3)
    const inserted = entries[disposition === 'detach' ? 2 : 1]
    expect(inserted).toMatchObject({ id: ids[2], noProg: true, rid: 'r' })
    expect(inserted.sg).toBe(disposition === 'keep' ? 'pair' : undefined)
    expect(inserted.sessionOnly).toBeUndefined()
  })

  it('keeps an unrelated timed callback and replaces only the selected duplicate', () => {
    const callback = vi.fn()
    useUI.getState().startWork(5, 'Hold', callback)

    submitSwap(1, EXDB[2], { mode: 'reps', sets: 2, reps: 8, weight: 30, note: 'New target' })
    vi.advanceTimersByTime(10_000)

    const active = useStore.getState().S.active
    expect(useUI.getState().work).toBeNull()
    expect(callback).toHaveBeenCalledOnce()
    expect(active.entries.map(value => value.id)).toEqual([ids[0], ids[2], ids[1]])
    expect(active.entries[1].target).toMatchObject({ mode: 'reps', sets: 1, reps: 5 })
    expect(active.entries[1].sessionOnly).toBe(true)
    expect(active.entries[0].sets).toEqual([{ w: 40, r: 5, done: false }])
    expect(active.entries[2].sets).toEqual([{ w: 40, r: 5, done: false }])
    expect(active.cur).toBe(1)
  })
})

// Discord, tharun_01: swapping an exercise while resting took the countdown and its Skip away
// until the next set. The rest is not the swap's business: it keeps running, pointing at its set.
describe('a rest running through a swap', () => {
  it.each(['rest', 'count-in'])('replacing a scheduled exercise during %s cancels only its automatic start', phase => {
    const from = '10565', to = '6560'
    useStore.getState().update(s => {
      s.autoHolds = true
      s.active.entries[1] = { id: from, target: { mode: 'time', sets: 1, sec: 20 }, sets: [{ sec: 20, w: 0 }] }
    })
    const startHold = vi.fn()
    const unbind = bindAuto({ peek: () => ({ idx: 1, id: useStore.getState().S.active.entries[1].id, i: 0, label: 'Hold', plan: 20 }), startHold })
    try {
      useUI.getState().startRest(10, 0, { forSet: 0 })
      if (phase === 'count-in') useUI.getState().skipRest()
      submitSwap(1, EXDB.find(e => e.id === to))
      expect(useStore.getState().S.active.entries[1].id).toBe(to)
      if (phase === 'rest') {
        expect(useUI.getState().timer).toMatchObject({ left: 10, forIdx: 0, forSet: 0 })
        expect(useUI.getState().timer.autoNext).toBeUndefined()
      }
      expect(useUI.getState().countIn).toBeNull()
      vi.advanceTimersByTime(15_000)
      expect(startHold).not.toHaveBeenCalled()
    } finally {
      unbind()
      useUI.getState().stopCountIn()
    }
  })

  it('keeps running when the next exercise is replaced in place', () => {
    useUI.getState().startRest(90, 0, { forSet: 0 })
    submitSwap(1, EXDB[2], { mode: 'reps', sets: 2, reps: 8, weight: 30 })
    const rest = useUI.getState().timer
    expect(rest).not.toBeNull()
    expect(rest.ready).toBeFalsy()
    expect(rest.forIdx).toBe(0)
    expect(rest.forSet).toBe(0)
  })

  it.each([{ done: true }, { done: true, warm: true }, { planSec: 30 }, { sides: { L: { done: true }, R: {} } }])('blocks a started slot with %j and retains its timer', facts => {
    useStore.getState().update(s => { Object.assign(s.active.entries[1].sets[0], facts) })
    useUI.getState().startRest(90, 1, { forSet: 0 })
    swapActiveWorkoutExercise(1)
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useUI.getState().timer).toMatchObject({ forIdx: 1, forSet: 0 })
    expect(useStore.getState().S.active.entries[1].sets[0]).toMatchObject(facts)
  })

  it.each([
    ['the swap chain', a => { a.entries[1].swapFrom = ['0289'] }],
    ['the current unit', a => { a.cur = 2 }],
    ['the proposed slot', a => { a.entries[1].target.reps = 8 }],
    ['the source', a => { a.entries[1].rid = 'other' }],
    ['the editor', a => { a.editingWorkoutId = 'old' }],
    ['a measured hold', a => { a.entries[1].sets[0].held = true }],
  ])('rejects the pending choice if %s changed', (_, change) => {
    useStore.getState().update(s => { s.active.entries[1].swapFrom = ['0150'] })
    swapActiveWorkoutExercise(1)
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB[2]))
    const confirm = useUI.getState().sheets.at(-1).render(() => {}).props
    useStore.getState().update(s => change(s.active))
    const before = useStore.getState().S
    useUI.getState().startRest(90, 1, { forSet: 0 })
    const rest = useUI.getState().timer
    act(() => confirm.onConfirm())
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().timer).toBe(rest)
  })

  it('rejects a stale picker, a running hold, groups and duplicate exercises', () => {
    swapActiveWorkoutExercise(1)
    const picker = useUI.getState().sheets.at(-1)
    const pick = picker.render(picker.close).props.onPick
    useStore.getState().update(s => { s.active.id += '-next' })
    act(() => pick(EXDB[2], true))
    expect(useStore.getState().S.active.entries[1].id).toBe(ids[0])
    useUI.setState({ sheets: [], work: { owner: { idx: 1 } } })
    swapActiveWorkoutExercise(1)
    expect(useUI.getState().sheets).toHaveLength(0)
    useUI.setState({ work: null })
    submitSwap(1, EXDB[1])
    expect(useStore.getState().S.active.entries[1].id).toBe(ids[0])
    expect(useUI.getState().sheets).toHaveLength(1)
    useUI.getState().closeSheet(useUI.getState().sheets[0].id)
    useStore.getState().update(s => { s.active.entries[1].group = {} })
    swapActiveWorkoutExercise(1)
    expect(useUI.getState().sheets).toHaveLength(0)
  })
})

// A slot of a routine kept out of progression (rehab, deload) stays out when it is swapped,
// whether the replacement takes its place or, beside logged sets, goes in after it.
describe('swapping an exercise kept out of progression', () => {
  const install = done => {
    const S = clone(DEF)
    S.routines = [{ id: 'rehab', name: 'Rehab', excludeFromProgression: true, ex: [] }]
    S.active = {
      id: 'swap-noprog', d: '2026-08-27', start: Date.now(), routineIds: ['rehab'], name: 'Rehab', bw: null, cur: 0,
      entries: [{ ...entry(ids[0], done), rid: 'rehab', noProg: true }],
    }
    useStore.setState({ S, user: null })
  }

  it('keeps it out when the replacement takes the slot', () => {
    install(false)
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 12, weight: 10 })
    const [swapped] = useStore.getState().S.active.entries
    expect(swapped).toMatchObject({ id: ids[2], rid: 'rehab', noProg: true })
    expect(swapped.plan.kind).toBe('off')
  })

  it.each([false, true])('uses the replacement’s own deload for Hide and progression (weekly %s)', weekly => {
    const S = clone(DEF)
    S.hideSuggestedReps = true
    S.weekStart = 1
    if (weekly) S.deloadCycle = { extra: ['2026-08-24'] }
    S.routines = [{ id: 'r', prog: 'adp', ex: [{ id: '0025', sets: 1, reps: 5, prog: 'linear' }] }]
    S.active = { id: 'w', d: '2026-08-27', start: Date.now(), routineId: 'r', entries: [
      { ...entry('0025'), rid: 'r', deload: true, plan: { kind: weekly ? 'deloadweek' : 'deload' } },
    ] }
    useStore.setState({ S, user: null })
    submitSwap(0, EXDB.find(e => e.id === '2330'))
    const { active } = useStore.getState().S
    const [swapped] = active.entries
    expect(swapped.id).toBe('2330')
    expect(hiddenReps(S, swapped, swapped.sets[0])).toBe(!weekly)
    expect(eligible(active, swapped)).toBe(!weekly)
  })

  it('keeps logged excluded work in place too', () => {
    install(true)
    swapActiveWorkoutExercise(0)
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useStore.getState().S.active.entries).toHaveLength(1)
  })
})

describe('active exercise swap locale coverage', () => {
  const required = [
    'Swap exercise',
    'Swap exercise?',
    'Logged sets stay with the original exercise. Choose where the replacement belongs.',
    'Keep replacement in this group',
    'Insert after this group',
    'Logged sets stay with the original exercise. The replacement will be inserted afterward.'
  ]
  const packs = import.meta.glob('./locales/*.js', { eager: true, import: 'default' })

  it('defines every new prompt in all twelve locale packs', () => {
    // Minus English (the source language) and minus any derived locale, which transforms its
    // base language's pack at load time instead of shipping one.
    const packed = Object.keys(LANGS).filter(code => code !== 'en' && !DERIVED_LOCALES[code])
    expect(Object.keys(packs)).toHaveLength(packed.length)
    Object.entries(packs).forEach(([path, pack]) => {
      required.forEach(key => expect(pack, `${path} is missing ${key}`).toHaveProperty(key))
    })
  })
})

// QA 1.3.9: the swap borrowed the routine editor's words — "Add exercise" over the picker and
// "Add to routine" on the confirm — while it changes only today's session.
describe('swap wording', () => {
  it('titles the picker as a swap and confirms into this workout', () => {
    swapActiveWorkoutExercise(1)
    const picker = useUI.getState().sheets.at(-1)
    const pickerView = picker.render(picker.close)
    expect(pickerView.props.title).toBe('Swap exercise')
    act(() => pickerView.props.onPick(EXDB[2]))
    const configSheet = useUI.getState().sheets.at(-1)
    const configView = configSheet.render(configSheet.close)
    expect(configView.props.confirmText).toBe('Use in this workout')
  })

  it('renders the swap icon on exercise card action buttons (#561)', () => {
    swapActiveWorkoutExercise(1)
    const host = renderTop()
    const icon = host.querySelector('.list .item .iconbtn.chev svg')
    expect(icon).not.toBeNull()
    expect(icon?.getAttribute('data-icon')).toBe('swap')
  })
})

describe('a free swap keeps the slot\'s sets, reps and rest (Discord)', () => {
  const pick = (index, exercise) => {
    swapActiveWorkoutExercise(index)
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(exercise, true))
  }
  it.each([[false, 45], [true, 42.5]])('opens from 0150’s own 40×12 with the replacement increment (backup %s)', (backup, expected) => {
    const start = Date.now()
    const id = '0150'
    const own = { sets: 1, repsMin: 8, reps: 12, prog: 'adp', inc: 2.5 }
    const S = { ...clone(DEF), progDefault: 'adp', routines: [{ id: 'before', name: 'Before', ex: [{ id, ...own }] }] }
    const earlier = { id: 'earlier', start: start - 86400000, exposureStart: start - 86400000, routineIds: ['before'] }
    const { entries } = buildCombinedEntries(S, earlier.routineIds)
    entries[0].sets = [{ w: 40, r: 12, done: true }]
    S.workouts = [buildCompletedWorkout({ ...earlier, entries }, { end: earlier.start + 60000 })]
    const slot = { id: '0025', sets: 3, repsMin: 8, reps: 12, restSec: 75, weight: 80,
      ...(backup && { subs: [id], subCfg: { [id]: own } }) }
    S.routines = [{ id: 'now', name: 'Now', ex: [slot] }]
    S.active = { id: 'today', start, exposureStart: start, routineIds: ['now'], cur: 0 }
    S.active.entries = buildCombinedEntries(S, S.active.routineIds).entries
    useStore.setState({ S })
    if (backup) swapActiveWorkoutToBackup(0, id)
    else pick(0, EXDB.find(e => e.id === id))
    const after = useStore.getState().S
    expect(after.active.entries[0]).toMatchObject({ id, rid: 'now', sessionOnly: true, swapFrom: ['0025'],
      planned: { sets: 3, repsMin: 8, reps: 12, first: true, policy: 'adp' }, target: { restSec: 75 } })
    expect(after.active.entries[0].sets.map(s => s.w)).toEqual([expected, expected, expected])
    expect(after.routines).toEqual(S.routines)
  })

  it.each([[null, 40, 35, 25], [null, 80, 85, 35], [20, 40, 35, 20]])('keeps only the planned seed %s when swapping back before the mass answer (%i to %i)', (weight, mass, answer, expected) => {
    const start = Date.now()
    const slot = { id: '0017', sets: 2, repsMin: 6, reps: 10, prog: 'adp', weight, subs: ['2330'] }
    const old = { id: 'before', ex: [{ ...slot, weight: null, repsMin: 8, reps: 12 }] }
    const current = { id: 'today', ex: [slot] }
    const S = { ...clone(DEF), routines: [old, current], stackWeights: { '0017': { weights: Array.from({ length: 20 }, (_, i) => 5 + i * 5) } } }
    const prior = start - 35 * 86400000
    const past = { id: 'past', start: prior, exposureStart: prior, mass, routineIds: [old.id] }
    const { entries } = buildCombinedEntries(S, past.routineIds)
    entries[0].sets = [{ w: 30, r: 8, done: true }]
    S.workouts = [buildCompletedWorkout({ ...past, entries }, { end: past.start + 60000 })]
    S.active = { id: 'live', start, exposureStart: start, mass: null, routineIds: [current.id], cur: 0 }
    S.active.entries = buildCombinedEntries(S, S.active.routineIds).entries
    useStore.setState({ S })
    const live = () => useStore.getState().S.active.entries[0]
    expect(live().sets[0].w).toBe(weight ?? 30)
    swapActiveWorkoutToBackup(0, '2330')
    expect(live().id).toBe('2330')
    swapActiveWorkoutToBackup(0, '0017')
    expect(live().id).toBe('0017')
    useStore.getState().update(s => {
      s.active.mass = answer
      refreshAfterMass(s, s.active.entries[0])
    })
    expect(live().sets.map(row => row.w)).toEqual([expected, expected])
    expect(live().openingReason.kind).toBe(weight ? 'plan' : 'estimate')
    expect(useStore.getState().S.workouts).toEqual(S.workouts)
  })

  it('leaves the cursor, timer and entry untouched when 501 per side would require 1002', () => {
    useStore.getState().update(s => {
      Object.assign(s.active.entries[1].target, { repsMin: 8, reps: 501 })
    })
    useUI.getState().startRest(90, 1, { forSet: 0 })
    const before = useStore.getState().S
    const rest = useUI.getState().timer
    pick(1, EXDB.find(e => e.id === '1952'))
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().timer).toBe(rest)
    expect(useUI.getState().toastMsg).toContain('compatible target')
  })

  it('keeps the live picker on a duplicate and closes it after a valid replacement', () => {
    swapActiveWorkoutExercise(1)
    const picker = useUI.getState().sheets.at(-1)
    const choose = picker.render(picker.close).props.onPick
    const before = useStore.getState().S
    act(() => choose(EXDB[1], true))
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().sheets.at(-1)).toBe(picker)
    expect(useUI.getState().toastMsg).toContain('already in this plan')
    act(() => choose(EXDB[2], true))
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useStore.getState().S.active.entries[1].id).toBe(EXDB[2].id)
  })
  it('the "+" swap opens at the slot\'s plan, at the new exercise\'s own weight', () => {
    useStore.getState().update(s => {
      Object.assign(s.active.entries[1].target, { sets: 4, reps: 12, repsMin: 8, restSec: 150, weight: 80 })
      s.active.entries[1].planned = { sets: 4, reps: 12, repsMin: 8 }
    })
    pick(1, EXDB.find(e => e.id === '0150'))
    const swapped = useStore.getState().S.active.entries[1]
    expect(swapped.id).toBe('0150')
    expect(swapped.target).toMatchObject({ sets: 4, reps: 12, repsMin: 8, restSec: 150 })
    expect(swapped.target.weight).not.toBe(80)
    expect(swapped.sets.filter(x => x.w === 80)).toEqual([])
  })
  it('preserves row rest and excludes settings edits from a swap', () => {
    useStore.getState().update(s => { s.active.entries[1].sets[0].restSec = 0 })
    submitSwap(1, EXDB.find(e => e.id === '0150'))
    const entry = useStore.getState().S.active.entries[1]
    expect(entry.sets[0].restSec).toBe(0)
    expect(entry.target).toMatchObject({ sets: 1, reps: 5 })
  })
  it('reps to a hold is incompatible', () => {
    pick(1, EXDB.find(e => e.id === '10565'))
    expect(useStore.getState().S.active.entries[1].id).toBe(ids[0])
  })
})
