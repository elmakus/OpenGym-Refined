// @vitest-environment happy-dom
import { LANGS, DERIVED_LOCALES } from './lib/i18n-core.ts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { swapActiveWorkoutExercise } from './sheets.jsx'
import { EXDB } from './lib/exercises.ts'
import { hiddenReps } from './lib/live-logging.ts'
import { eligible } from './lib/work-evidence.ts'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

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
})

describe('active exercise swap sheet flow', () => {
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
