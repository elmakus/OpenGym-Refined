// @vitest-environment happy-dom
// "Don't count for progression" for the whole workout, from the header ⋮ (Discord, asierlama:
// "exclude the current workout" on an injury day), against the real store, sheets and editor:
// every exercise gets the marker, it switches off again, what joins the session later follows it,
// and the #203 editor opens, changes and saves it.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { editCompletedSession } from '../lib/session-edit.js'
import { lastEntryFor } from '../lib/history.ts'
import { readSession } from '../lib/progression.ts'
import { EXDB, EXIDX } from '../lib/exercises.ts'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { buildCompletedWorkout } from '../lib/finish-workout.ts'
import { finishCompare } from '../lib/finish-compare.js'
import { changeSet, toggleLogged } from '../lib/live-logging.ts'
import { routineOffers } from '../lib/routine-update.ts'
import { swapActiveWorkoutExercise } from '../sheets.jsx'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const BENCH = '0025'
const ROW = '0027'
const SQUAT = '0043'
const routines = [
  { id: 'main', name: 'Main', ex: [{ id: BENCH, sets: 1, reps: 5, weight: 100 }, { id: ROW, sets: 1, reps: 8, weight: 60 }] },
  { id: 'legs', name: 'Legs', ex: [{ id: SQUAT, sets: 1, reps: 5, weight: 80 }] },
  { id: 'deload', name: 'Deload', excludeFromProgression: true, ex: [{ id: ROW, sets: 1, reps: 8, weight: 40 }] },
]
const entry = (id, rid, w, extra = {}) => ({ id, rid, target: { sets: 1, reps: 5, weight: w }, sets: [{ w, r: 5, done: false }], ...extra })
const HEADER_SUB = 'Every exercise in this workout'

let root
let container
let sheetRoot
let sheetContainer

function mount(S) {
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
function renderWorkout(entries, { workouts = [] } = {}) {
  const S = clone(DEF)
  S.routines = clone(routines)
  S.workouts = clone(workouts)
  // List view: every exercise's card is on screen at once.
  S.active = { id: 'session', d: '2026-09-24', start: Date.now(), routineIds: ['main'], routineId: 'main', name: 'Main', bw: null, cur: 0, workoutView: 'list', entries }
  mount(S)
}
function renderEditor(saved) {
  const S = clone(DEF)
  S.routines = clone(routines)
  S.workouts = [clone(saved)]
  S.workoutView = 'list'
  editCompletedSession(S, saved.id)
  mount(S)
}

function renderTopSheet() {
  if (sheetRoot) act(() => sheetRoot.unmount())
  if (sheetContainer) sheetContainer.remove()
  const sheet = useUI.getState().sheets.at(-1)
  expect(sheet).toBeTruthy()
  sheetContainer = document.createElement('div')
  document.body.appendChild(sheetContainer)
  sheetRoot = createRoot(sheetContainer)
  act(() => sheetRoot.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return sheetContainer
}
// The rarely used rows sit folded under More (MenuSheet's `more`, v1.4.4): open it like a user would.
const unfold = c => { const m = c.querySelector('.menu-more'); if (m) act(() => m.click()); return c }
const openHeaderMenu = () => {
  const more = container.querySelector('button[aria-label="Workout options"]')
  expect(more).toBeTruthy()
  act(() => more.click())
  return unfold(renderTopSheet())
}
const headerItem = () => [...openHeaderMenu().querySelectorAll('.menu-item')]
  .find(it => it.querySelector('.tt')?.textContent === 'Don’t count for progression' && it.querySelector('.ss')?.textContent === HEADER_SUB)
// Opened outside act(): the menu is rendered by nested act() calls, which an outer one would
// batch until it ends, so the item would not be there yet to tap.
const tapHeaderItem = () => {
  const item = headerItem()
  expect(item).toBeTruthy()
  act(() => item.click())
}
const isOn = item => !!item.querySelector('.menu-on.is-on')
const markers = () => [...container.querySelectorAll('.noprog')]
const active = () => useStore.getState().S.active

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  root = null; container = null; sheetRoot = null; sheetContainer = null
})

afterEach(() => {
  if (sheetRoot) act(() => sheetRoot.unmount())
  if (sheetContainer) sheetContainer.remove()
  if (root) act(() => root.unmount())
  if (container) container.remove()
  useUI.getState().stopRest()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('session-only choices on Cards', () => {
  const bench = { id: BENCH, sets: 2, repsMin: 8, reps: 12, weight: 80, prog: 'adp' }
  function start(ex, other = []) {
    const start = Date.now()
    const S = { ...clone(DEF), routines: [{ id: 'main', name: 'Main', ex }, ...other], workoutView: 'cards',
      active: { id: 'session', start, exposureStart: start, mass: 80, routineIds: ['main'], routineId: 'main', cur: 0, workoutView: 'cards' } }
    S.active.entries = buildCombinedEntries(S, ['main']).entries
    return act(async () => { mount(S) })
  }
  const pick = () => {
    const sheet = useUI.getState().sheets.at(-1)
    return sheet.render(sheet.close).props.onPick
  }
  const add = () => {
    act(() => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise').click())
    return pick()
  }
  const swap = (index, id) => {
    act(() => swapActiveWorkoutExercise(index))
    act(() => pick()(EXIDX[id], true))
  }

  it('continues one picker across two quick adds and a configured timed alternative', async () => {
    await start([bench])
    const choose = add()
    const picker = useUI.getState().sheets.at(-1)
    act(() => choose(EXIDX['0017'], true))
    const before = useStore.getState().S
    act(() => choose(EXIDX['0017'], true))
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().toastMsg).toContain('already in this plan')
    act(() => choose(EXIDX['0652'], true))
    expect(active().entries.map(e => e.id)).toEqual([BENCH, '0017', '0652'])
    expect(active().cur).toBe(2)
    act(() => choose(EXIDX['10565'], false))
    const form = renderTopSheet()
    expect([...form.querySelectorAll('.stp-l')].map(el => el.textContent)).toEqual(['Sets', 'Seconds'])
    for (const [label, value] of [['Sets', '1'], ['Seconds', '30']]) act(() => {
      const input = form.querySelector('input[aria-label="' + label + '"]')
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => [...form.querySelectorAll('button')].find(b => b.textContent === 'Add to this workout').click())
    expect(useUI.getState().sheets.at(-1).id).toBe(picker.id)
    expect(active().cur).toBe(3)
    expect(active().entries[3]).toMatchObject({ id: '10565', target: { sets: 1, sec: 30 } })
    for (const e of active().entries.slice(1)) expect(e).toMatchObject({ rid: 'main', sessionOnly: true, addedInSession: true })
    expect(useStore.getState().S.routines[0].ex).toEqual([bench])
  })

  it.each([true, false])('adds a two posts exercise on Cards without carrying an unavailable hidden seed (quick=%s)', async quick => {
    const id = '7384', start = Date.now()
    const last = { id: 'old', d: '2026-09-24', start: start - 86400000,
      entries: [{ id, target: { sets: 2, repsMin: 8, reps: 12, weight: 21 },
        sets: [{ w: 21, r: 10, done: true }, { w: 20, r: 10, done: true }] }] }
    const S = { ...clone(DEF), unit: 'kg', workouts: [last], loadKind: { [id]: 'balanced' }, workoutView: 'cards',
      active: { id: 'session', start, cur: 0, workoutView: 'cards', entries: [entry(BENCH, null, 20)] } }
    await act(async () => { mount(S) })
    const choose = add()
    act(() => choose(EXIDX[id], quick))
    if (!quick) {
      const form = renderTopSheet()
      act(() => [...form.querySelectorAll('button')].find(b => b.textContent === 'Add to this workout').click())
    }
    expect(active().entries[1]).toMatchObject({ id, target: { weight: null } })
    expect(active().entries[1].sets.map(r => r.w)).toEqual([null, 20])
    expect(useStore.getState().S.workouts[0]).toEqual(last)
  })

  it('does not copy frozen back-off grades into a newly added exercise on Cards', async () => {
    const id = '7384', start = Date.now()
    const last = { id: 'old', d: '2026-09-24', start: start - 86400000,
      entries: [{ id, target: { sets: 3, repsMin: 8, reps: 12, weight: 20, backoff: true, inc: 5,
        backoffStep: 1.25, rowWeights: [0, 15, 0] }, sets: [20, 15, 17.5].map(w => ({ w, r: 12, done: true })) }] }
    const S = { ...clone(DEF), unit: 'kg', workouts: [last], loadKind: { [id]: 'balanced' }, workoutView: 'cards',
      active: { id: 'session', start, cur: 0, workoutView: 'cards', entries: [entry(BENCH, null, 20)] } }
    await act(async () => { mount(S) })
    const choose = add()
    act(() => choose(EXIDX[id], true))
    const st = useStore.getState().S
    const added = st.active.entries[1]
    expect(added.sets.map(r => r.w)).toEqual([20, 15, 17.5])
    for (let i = 0; i < 3; i++) expect(toggleLogged(st, added, i)).toBe(true)
    expect(readSession(added).reps).toEqual([12, 0, 12])
    expect(readSession(last.entries[0]).reps).toEqual([12, 12, 12])
    expect(st.workouts[0]).toEqual(last)
  })

  it('protects the unstarted group, inactive members and canonical aliases while allowing a standalone addition', async () => {
    const group = { id: '0017', sets: 3, repsMin: 10, reps: 15, members: [{ id: '0652' }, { id: '2330' }] }
    await start([group, { id: '0001', sets: 1, reps: 10 }])
    act(() => swapActiveWorkoutExercise(0))
    expect(useUI.getState().sheets).toHaveLength(0)
    const choose = add()
    const before = useStore.getState().S
    for (const id of ['2330', '2476']) {
      act(() => choose({ id }, true))
      expect(useStore.getState().S).toBe(before)
      expect(useUI.getState().toastMsg).toContain('already in this plan')
    }
    act(() => choose(EXIDX[BENCH], true))
    expect(active().entries[1]).toMatchObject({ id: BENCH, sessionOnly: true })
    expect(active().entries[0].group.stage).toBe(1)
    expect(useStore.getState().S.routines[0].ex[0]).toEqual(group)
  })

  it('refuses Swap and Add at an inactive reservation and permits a different exact range', async () => {
    const group = { id: '0017', sets: 3, repsMin: 8, reps: 12, members: [{ id: '0652' }, { id: '2330' }] }
    await start([bench], [{ id: 'pull', name: 'Pull', ex: [group] }])
    const before = useStore.getState().S
    swap(0, '2330')
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().toastMsg).toContain('8–12 conflicts with Pull')
    act(() => useUI.getState().closeAll())
    const choose = add()
    act(() => choose(EXIDX['2330'], false))
    const form = useUI.getState().sheets.at(-1)
    const save = form.render(form.close).props.onSave
    act(() => { expect(save({ sets: 2, repsMin: 8, reps: 12 })).toBe(false) })
    expect(useStore.getState().S).toBe(before)
    act(() => { expect(save({ sets: 2, repsMin: 8, reps: 13 })).toBe(true) })
    expect(active().entries[1]).toMatchObject({ id: '2330', planned: { sets: 2, repsMin: 8, reps: 13 } })
  })

  it.each([false, true])('keeps the re-added source separate from the original slot through Finish (replaced %s)', async replaced => {
    await start([bench])
    swap(0, '1952')
    swap(0, '0150')
    const choose = add()
    act(() => choose(EXIDX[BENCH], true))
    if (replaced) swap(1, '1952')
    const S = useStore.getState().S
    const last = replaced ? '1952' : BENCH
    expect(active().entries).toMatchObject([
      { id: '0150', sessionOnly: true, swapFrom: [BENCH, '1952'] },
      { id: last, sessionOnly: true, addedInSession: true },
    ])
    const st = clone(S)
    const a = st.active
    for (const e of a.entries) {
      expect(changeSet(st, e, 0, 'w', 40)).toBe(true)
      for (const side of e.target.side ? ['R', 'L'] : [undefined]) {
        changeSet(st, e, 0, 'r', 12, side)
        expect(toggleLogged(st, e, 0, side)).toBe(true)
      }
    }
    expect(routineOffers(a, S.routines)).toEqual([])
    const w = buildCompletedWorkout(a, { end: a.start + 60000 })
    expect(w.entries.map(e => [e.id, e.sessionOnly])).toEqual([['0150', true], [last, true]])
    expect(finishCompare({ ...S, workouts: [w], active: null }, w).map(r => r.next)).toEqual([null, null])
    expect(S.routines[0].ex).toEqual([bench])
  })
})

describe('don’t count the whole workout for progression', () => {
  it('the header ⋮ keeps every exercise out, each card shows the marker, and a second tap counts them again', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'main', 60)])
    const item = headerItem()
    expect(item).toBeTruthy()
    expect(isOn(item)).toBe(false)
    act(() => item.click())

    expect(active().noProg).toBe(true)
    expect(active().entries.map(e => e.noProg)).toEqual([true, true])
    expect(markers()).toHaveLength(2)
    expect(markers().every(m => m.textContent.includes('Not counted for progression'))).toBe(true)
    // The routine is not touched.
    expect(useStore.getState().S.routines.find(r => r.id === 'main').excludeFromProgression).toBeUndefined()

    const again = headerItem()
    expect(isOn(again)).toBe(true)
    act(() => again.click())
    expect(active().noProg).toBeUndefined()
    expect(active().entries.map(e => e.noProg)).toEqual([undefined, undefined])
    expect(markers()).toHaveLength(0)
  })

  it('switched off, an exercise a deload routine keeps out stays out', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'deload', 40, { noProg: true })])
    tapHeaderItem()
    tapHeaderItem()
    expect(active().entries.map(e => e.noProg)).toEqual([undefined, true])
  })

  it('is not offered when a deload routine already keeps every exercise out', () => {
    renderWorkout([entry(ROW, 'deload', 40, { noProg: true })])
    expect(headerItem()).toBeUndefined()
  })

  it('one card’s Undo counts that exercise again and the header no longer says the whole workout', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'main', 60)])
    tapHeaderItem()
    const undo = [...markers()[1].querySelectorAll('button')].find(b => b.textContent === 'Undo')
    act(() => undo.click())
    expect(active().entries.map(e => e.noProg)).toEqual([true, undefined])
    expect(active().noProg).toBeUndefined()
    expect(isOn(headerItem())).toBe(false)
  })

  it('an exercise added afterwards joins it', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    tapHeaderItem()
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.map(e => [e.id, e.noProg])).toEqual([[BENCH, true], [SQUAT, true]])
  })

  // Only the addition is session-only.
  it('an exercise added to a routine session is marked as added there', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.map(e => [e.id, e.rid, e.sessionOnly])).toEqual([[BENCH, 'main', undefined], [SQUAT, 'main', true]])
  })

  it('does not offer an entire routine to a live session kept out of progression', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    tapHeaderItem()
    expect(openHeaderMenu().textContent).not.toContain('Add routine')
    expect(active().entries).toHaveLength(1)
    expect(active().entries[0].noProg).toBe(true)
  })

  it('without it, an exercise kept out on its own is not passed on to one added after it', () => {
    renderWorkout([entry(BENCH, 'main', 100, { noProg: true })])
    expect(isOn(headerItem())).toBe(false)
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.find(e => e.id === SQUAT).noProg).toBeUndefined()
  })
})

// The #203 editor is the same screen on a copy of the saved workout.
describe('the whole-workout switch in the saved-workout editor', () => {
  const done = (id, w) => ({ id, rid: 'main', target: { sets: 1, reps: 5, weight: w }, sets: [{ w, r: 5, done: true }] })
  const counting = { id: 'saved', d: '2026-09-22', start: 1000, end: 2000, routineIds: ['main'], name: 'Main', entries: [done(BENCH, 100), done(ROW, 60)] }
  const excluded = { ...counting, excludeFromProgression: true, entries: counting.entries.map(e => ({ ...e, noProg: true })) }
  const earlier = { id: 'earlier', d: '2026-09-20', start: 0, end: 1, routineIds: ['main'], name: 'Main', entries: [done(BENCH, 90)] }
  const saveButton = () => container.querySelector('button[aria-label="Save changes"]')
  const saved = () => useStore.getState().S.workouts.find(w => w.id === 'saved')

  it('a workout kept out as a whole opens with the switch on; switched off and saved, it counts again', () => {
    renderEditor(excluded)
    expect(active().editingWorkoutId).toBe('saved')
    expect(markers()).toHaveLength(2)
    const item = headerItem()
    expect(isOn(item)).toBe(true)
    act(() => item.click())
    act(() => saveButton().click())

    expect(active()).toBeNull()
    expect(saved()).not.toHaveProperty('excludeFromProgression')
    expect(saved().entries.some(e => 'noProg' in e)).toBe(false)
    expect(lastEntryFor(useStore.getState().S, BENCH, 'main').d).toBe('2026-09-22')
  })

  it('switched on in the editor and saved, the workout is kept out like one finished that way', () => {
    renderEditor(counting)
    act(() => useStore.getState().update(s => { s.workouts.push(clone(earlier)) }))
    tapHeaderItem()
    expect(markers()).toHaveLength(2)
    act(() => saveButton().click())

    expect(saved().excludeFromProgression).toBe(true)
    expect(saved().entries.every(e => e.noProg === true)).toBe(true)
    expect(saved()).not.toHaveProperty('noProg')
    expect(lastEntryFor(useStore.getState().S, BENCH, 'main').d).toBe('2026-09-20')
  })
})
