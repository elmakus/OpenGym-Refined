// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import App, { widgetLinkDeps } from './App.jsx'
import { buildSessionEntries } from './lib/session-start.js'
import { buildCompletedWorkout } from './lib/finish-workout.ts'
import { dayOf } from './lib/weigh-ins.js'
import { runWidgetLink } from './lib/widget-links.js'
import { discardWorkoutNow, finishWorkoutNow, finishWorkoutSheet } from './sheets.jsx'
import { massAt } from './lib/work-evidence.ts'
import { adpResults } from './lib/adp.ts'
import { MOBILE } from './lib/mobile.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

vi.mock('./lib/sound.js', () => ({ prepareAudio: vi.fn(),
  setPlayOnSilent: vi.fn(), setVibrate: vi.fn(), setAlarmBuzzer: vi.fn(),
  beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(),
}))
vi.mock('./lib/api.js', async importOriginal => ({
  ...await importOriginal(), api: vi.fn(() => Promise.resolve({})), beacon: vi.fn(),
}))
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root, original
let full = false
const write = Storage.prototype.setItem
const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
  if (full && key === 'gym_state_v1') throw new DOMException('quota', 'QuotaExceededError')
  return write.call(this, key, value)
})
afterAll(() => storage.mockRestore())

beforeEach(() => {
  vi.useFakeTimers()
  original = useStore.getState()
  localStorage.setItem('gym_guest', '1')
  window.location.hash = '#/workout'
  window.scrollTo = vi.fn()
  const S = structuredClone(DEF)
  S.sound = false
  S.active = { id: 'test', name: 'Test', start: Date.now(), cur: 0, entries: [
    { id: '1001', target: { mode: 'reps' }, sets: [{ w: 10, r: 5, done: false }, { w: 10, r: 5, done: false }] },
  ] }
  useStore.setState({ S, user: null, ready: true, boot: vi.fn() })
  useUI.setState({ sheets: [], work: null, timer: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  full = false
  act(() => root.unmount())
  host.remove()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useStore.setState(original)
  vi.advanceTimersByTime(350) // Let Modals finish restoring scroll before happy-dom goes away.
  vi.useRealTimers()
  localStorage.clear()
})

// The owner, 2026-10-14: no extra bottom button to complete or finish during a workout (#563 is
// undone). The running workout has the whole screen again; Finish lives in its header.
it('a running workout has no tab bar and no bottom action; minimized, the tabs and Resume are back', async () => {
  await act(async () => root.render(<App />))
  expect(host.querySelector('#tabbar')).toBeNull()
  expect(document.body.classList.contains('no-tabbar')).toBe(true)
  await act(async () => host.querySelector('.whdr button[aria-label="Minimize"]').click())
  expect(host.querySelectorAll('#tabbar button')).toHaveLength(5)
  expect(host.querySelector('#tabbar .start').getAttribute('aria-label')).toBe('Resume')
  await act(async () => host.querySelector('#tabbar .start').click())
  expect(host.querySelector('#tabbar')).toBeNull()
  expect(useStore.getState().S.active.entries[0].sets.map(s => s.done)).toEqual([false, false])
})

it.each([{ editingWorkoutId: 'saved' }, { backfill: true }])('past workouts have no tab bar either: %j', async flags => {
  useStore.getState().update(s => Object.assign(s.active, flags), false)
  await act(async () => root.render(<App />))
  expect(host.querySelector('#tabbar')).toBeNull()
  expect(document.body.classList.contains('no-tabbar')).toBe(true)
})

const dialog = () => host.querySelector('[role=dialog]')
const click = text => act(() => [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === text).click())
const type = (input, text) => act(() => {
  input.focus()
  Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.blur()
})
const active = () => useStore.getState().S.active

it.each([['Save', 26], ['Skip', 29]])('waits for a valid full-body anchor and asks for approximate mass once (%s)', async (action, expected) => {
  const cfg = { id: '0017', sets: 2, reps: 12, repsMin: 8, prog: 'adp', inc: 1, weight: 30 }
  useStore.getState().update(s => {
    s.active.entries = buildSessionEntries(s, { id: 'r', ex: [cfg] })
    s.active.workoutView = 'cards'
    s.active.mass = null
  })
  await act(async () => root.render(<App />))
  const tick = () => act(() => host.querySelector('.setrow [role=checkbox]').click())
  type(host.querySelector('.setrow .r input'), '14')
  expect(useUI.getState().sheets).toHaveLength(0)
  tick()
  expect(active().entries[0].sets[1].w).toBe(30)
  expect(useUI.getState().sheets.at(-1)?.locked).toBe(true)
  expect(dialog().textContent).toMatch(/approximate/i)
  expect(dialog().querySelector('input').value).toBe('')
  for (const bad of ['', '5e0', '-50', '−50', '0', '8.0.0']) {
    type(dialog().querySelector('input'), bad)
    click('Save')
    expect(active().massPrompt).toBe('pending')
  }
  if (action === 'Save') type(dialog().querySelector('input'), '80')
  click(action)
  const S = useStore.getState().S
  expect(active().massPrompt).toBe('answered')
  expect(S.bodyweight.map(x => x.w)).toEqual(action === 'Save' ? [80] : [])
  expect(active().mass).toBe(action === 'Save' ? 80 : null)
  expect(massAt(S, { start: Date.now() + 86400000 })).toBe(active().mass)
  expect(active().entries[0].sets[1].w).toBe(expected)
  tick()
  tick()
  expect(useUI.getState().sheets).toHaveLength(0)
})

it('waits for the current profile before presenting the restored question', async () => {
  useStore.getState().update(s => { s.active.massPrompt = 'pending' })
  useStore.setState({ ready: false })
  await act(async () => root.render(<App />))
  expect(dialog()).toBeNull()
  expect(!!host.querySelector('.setrow')).toBe(!MOBILE)
  act(() => useStore.setState({ ready: true }))
  expect(dialog().textContent).toMatch(/approximate/i)
})

async function assistedCards(cfg, weights) {
  useStore.getState().update(s => {
    s.stackWeights = { [cfg.id]: { weights } }
    s.workoutView = s.active.workoutView = 'cards'
    s.active.mass = null
    s.active.entries = buildSessionEntries(s, { id: 'r', ex: [cfg] })
  })
  await act(async () => root.render(<App />))
  const row = i => host.querySelectorAll('.setrow')[i]
  const tick = i => act(() => row(i).querySelector('[role=checkbox]').click())
  const sets = () => active().entries[0].sets
  return { row, tick, sets }
}

it.each([
  ['Save', 15, 14, 26], ['Skip', 15, 14, 27.5], ['Save', 9, 9, 30], ['Skip', 9, 9, 30],
])('%s after R%i/L%i refreshes the weaker paired result and retains the rest deadline', async (action, right, left, w) => {
  const cfg = { id: '0017', sets: 2, side: true, reps: 24, repsMin: 16, prog: 'adp', restSec: 90,
    warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }
  const { row, tick, sets } = await assistedCards(cfg, [5, 26, 27.5, 30, 80])
  type(row(0).querySelector('.w input'), '30')
  expect(sets()[0].warmup).toBe(true)
  tick(0)
  tick(1)
  expect(dialog()).toBeNull()
  type(row(3).querySelector('.r input'), String(right))
  tick(3)
  expect(dialog()).toBeNull()
  type(row(2).querySelector('.r input'), String(left))
  tick(2)
  expect(dialog().textContent).toMatch(/approximate/i)
  expect(sets()[2].sides.L).toMatchObject({ w: 30, r: 12 })
  const deadline = useUI.getState().timer.endsAt
  act(() => vi.advanceTimersByTime(2000))
  if (action === 'Save') type(dialog().querySelector('input'), '80')
  click(action)
  expect(useUI.getState().timer.endsAt).toBe(deadline)
  expect(active().massPrompt).toBe('answered')
  expect(useStore.getState().S.bodyweight.map(r => r.w)).toEqual(action === 'Save' ? [80] : [])
  for (const part of Object.values(sets()[2].sides)) expect(part).toMatchObject({ w, r: left === 9 ? 9 : 12 })
  tick(2)
  tick(2)
  expect(useUI.getState().sheets).toHaveLength(0)
})

it.each([
  [50, 40, 60, 50, 45], [70, 50, 75, 65, 65], [80, 60, 90, 75, 75],
])('rechecks generated Own assistance after editing only reps and saving mass %i', async (mass, work, first, second, pin) => {
  const cfg = { id: '0017', sets: 2, repsMin: 8, reps: 12, prog: 'adp',
    warmup: 'own', warmupRows: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }] }
  const { row, tick, sets } = await assistedCards(cfg, Array.from({ length: 20 }, (_, i) => 5 * (i + 1)))
  type(row(0).querySelector('.w input'), String(work))
  expect(sets().slice(0, 2).map(r => [r.w, r.r])).toEqual([[first, 8], [second, 5]])
  type(row(0).querySelector('.r input'), '9')
  type(row(2).querySelector('.r input'), '8')
  tick(2)
  expect(active().massPrompt).toBe('pending')
  type(dialog().querySelector('input'), String(mass))
  click('Save')
  expect(useStore.getState().S.bodyweight.map(r => r.w)).toEqual([mass])
  expect(sets().slice(0, 2).map(r => [r.w, r.r])).toEqual([[pin, 9], [pin, 5]])
  tick(0)
  tick(1)
  expect(sets().slice(0, 3)).toMatchObject([
    { w: pin, r: 9, done: true }, { w: pin, r: 5, done: true }, { w: work, r: 8, done: true },
  ])
})

async function openMassPair(routine, { days, mass, w, r, compatible, plates }) {
  const [trigger, later] = routine.ex
  useStore.getState().update(s => {
    s.stackWeights = { '0017': { weights: Array.from({ length: 20 }, (_, i) => 5 * (i + 1)) } }
    if (plates) s.plates = { kg: plates }
    s.workoutView = s.active.workoutView = 'cards'
    const start = s.active.start - days * 86400000
    const old = { id: 'previous', d: dayOf(start), start, exposureStart: start, mass, routineId: routine.id }
    old.entries = buildSessionEntries({ ...s, active: old }, { id: routine.id, ex: [
      trigger, compatible ? later : { ...later, repsMin: 8, reps: 12 },
    ] })
    Object.assign(old.entries[1].sets.find(row => !row.warmup), { w, r, done: true })
    s.workouts = [buildCompletedWorkout(old, { end: start + 60000 })]
    s.routines = [routine]
    s.active.mass = null
    s.active.d = dayOf(s.active.start)
    s.active.exposureStart = s.active.start
    s.active.routineId = routine.id
    s.active.entries = buildSessionEntries(s, routine)
  })
  await act(async () => root.render(<App />))
  return useStore.getState().S
}

it.each([false, true])('uses the Start initializer for untouched assistance after a superset mass answer (compatible %s)', async compatible => {
  const trigger = { id: '0841', sg: 'pair', sets: 2, reps: 10, repsMin: 6, prog: 'adp' }
  const help = { ...trigger, id: '0017', warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }
  const routine = { id: 'r', ex: [trigger, help] }
  const before = await openMassPair(routine, { days: 56, mass: 80, w: 75, r: 9, compatible })
  expect(active().entries[1].sets.map(r => r.w)).toEqual([100, 75, 75])
  const known = buildSessionEntries({ ...before, active: { ...active(), mass: 75 } }, routine)[1]
  expect(known.sets.map(r => r.w)).toEqual(compatible ? [70, 70, 70] : [null, null])
  type(host.querySelector('.setrow .w input'), '5')
  act(() => host.querySelector('.setrow [role=checkbox]').click())
  expect(active().massPrompt).toBe('pending')
  type(dialog().querySelector('input'), '75')
  click('Save')
  expect(active().entries[1].sets).toMatchObject(known.sets)
  if (!compatible) expect(active().entries[1].target.weight).toBeNull()
  const workIds = e => e.sets.filter(r => !r.warmup).map(r => r.sid)
  expect(workIds(active().entries[1])).toEqual(workIds(before.active.entries[1]))
  expect(useStore.getState().S.workouts).toEqual(before.workouts)
})

it.each([
  [75, 80, [7.5, 11.25, 15, 15]],
  [80, 75, [12.5, 18.75, 25, 25]],
])('refreshes the weighted opening and Own ramp after a superset mass answer (%i to %i kg)', async (prior, mass, expected) => {
  const trigger = { id: '0017', sg: 'pair', sets: 2, reps: 10, repsMin: 6, prog: 'adp' }
  const weighted = { ...trigger, id: '0841', warmup: 'own', warmupRows: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }] }
  const routine = { id: 'r', ex: [trigger, weighted] }
  const plates = { 1.25: 2, 2.5: 1, 5: 2, 10: 1, 15: 2, 20: 1, 25: 1 }
  const before = await openMassPair(routine, { days: 35, mass: prior, w: 20, r: 8, plates })
  const known = buildSessionEntries({ ...before, active: { ...active(), mass } }, routine)[1]
  expect(known.sets.map(r => r.w)).toEqual(expected)
  expect(active().entries[1].sets.map(r => r.w)).toEqual([10, 15, 20, 20])
  type(host.querySelector('.setrow .w input'), '30')
  act(() => host.querySelector('.setrow [role=checkbox]').click())
  expect(active().massPrompt).toBe('pending')
  type(dialog().querySelector('input'), String(mass))
  click('Save')
  expect(useStore.getState().S.bodyweight.map(r => r.w)).toEqual([mass])
  expect(useStore.getState().S.workouts).toEqual(before.workouts)
  expect(active().entries[1].sets).toMatchObject(known.sets)
  expect(active().entries[1].target.weight).toBe(expected[2])
  expect([...host.querySelectorAll('[data-exidx="1"] .setrow .w input')].map(el => Number(el.value))).toEqual(expected)
})

it('keeps performed assistance at the newly supplied mass without awarding progression', async () => {
  const cfg = { id: '0017', sets: 2, reps: 12, repsMin: 8, prog: 'adp' }
  const { row, tick } = await assistedCards(cfg, [5, 30, 80])
  type(row(0).querySelector('.w input'), '80')
  tick(0)
  type(dialog().querySelector('input'), '80')
  click('Save')
  const e = active().entries[0]
  expect(e.sets[0]).toMatchObject({ w: 80, done: true })
  expect(e.sets[1].w).toBe(30)
  expect(adpResults(useStore.getState().S, e, active())).toBeNull()
})

it.each(['Save', 'Skip'])('keeps the pending answer and input when primary storage refuses %s', async action => {
  useStore.getState().update(s => { s.active.massPrompt = 'pending' })
  await act(async () => root.render(<App />))
  type(dialog().querySelector('input'), '80')
  const before = useStore.getState().S
  const stored = localStorage.getItem('gym_state_v1')
  full = true
  click(action)
  expect(active().massPrompt).toBe('pending')
  expect(useStore.getState().S).toBe(before)
  expect(localStorage.getItem('gym_state_v1')).toBe(stored)
  expect(dialog().querySelector('input').value).toBe('80')
  expect(useUI.getState().toastMsg).toMatch(/still open.*storage/)
  full = false
  click(action)
  expect(active()).toMatchObject({ massPrompt: 'answered', mass: action === 'Save' ? 80 : null })
  expect(useStore.getState().S.bodyweight).toHaveLength(action === 'Save' ? 1 : 0)
  expect(useUI.getState().sheets).toHaveLength(0)
})

it.each([['Save', false], ['Skip', true]])('holds the next count-in under the mass question until %s (late wake %s)', async (action, delayed) => {
  useStore.getState().update(s => {
    s.autoHolds = true
    s.active.entries = buildSessionEntries(s, { id: 'r', ex: [
      { id: '0017', sets: 1, reps: 12, repsMin: 8, prog: 'adp', inc: 1, nextRestSec: 10 },
      { id: '0334', sets: 1, mode: 'time', sec: 20 },
    ] })
    s.active.workoutView = 'cards'
    s.active.mass = null
  })
  await act(async () => root.render(<App />))
  type(host.querySelector('.setrow .w input'), '30')
  act(() => host.querySelector('.setrow [role=checkbox]').click())
  expect(active().massPrompt).toBe('pending')
  expect(useUI.getState().timer?.total).toBe(10)
  act(() => {
    if (!delayed) vi.advanceTimersByTime(16000)
    else {
      vi.setSystemTime(Date.now() + 16000)
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
  expect(dialog().textContent).toMatch(/approximate/i)
  expect(useUI.getState().work).toBeNull()
  expect(useUI.getState().countIn).toMatchObject({ waiting: true, left: 3, owner: { idx: 1, i: 0 } })
  expect(useUI.getState().startWork(20, 'Hold', null, useUI.getState().countIn.owner)).toBe(false)
  if (action === 'Save') type(dialog().querySelector('input'), '80')
  click(action)
  act(() => vi.advanceTimersByTime(2999))
  expect(useUI.getState().work).toBeNull()
  act(() => vi.advanceTimersByTime(1))
  expect(useUI.getState().work).toMatchObject({ total: 20, owner: { idx: 1, i: 0 } })
  expect(active().entries[1].sets[0].done).toBeFalsy()
})

it.each(['Save', 'Skip'])('restores the locked question on Home, with no Finish continuation after %s on the last set', async action => {
  window.location.hash = '#/home'
  useStore.getState().update(s => {
    for (const row of s.active.entries[0].sets) row.done = true
    s.active.massPrompt = 'pending'
  })
  await act(async () => root.render(<App />))
  expect(host.querySelector('#tabbar')).toBeTruthy()
  expect(dialog()?.textContent).toMatch(/approximate/i)
  act(() => {
    host.querySelector('.mback').click()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    finishWorkoutNow()
    finishWorkoutSheet()
    discardWorkoutNow()
  })
  expect(active()?.massPrompt).toBe('pending')
  expect(runWidgetLink({ action: 'start', finish: true }, widgetLinkDeps())).toBe(false)
  expect(useUI.getState().sheets).toHaveLength(1)
  if (action === 'Save') type(dialog().querySelector('input'), '80')
  click(action)
  expect(active().massPrompt).toBe('answered')
  expect(useStore.getState().S.workouts).toHaveLength(0)
  expect(useUI.getState().sheets).toHaveLength(0)
})

it.each(['owner', 'readiness', 'workout'])('rechecks %s before accepting a large-change confirmation', async change => {
  useStore.getState().update(s => {
    s.bodyweight = [{ d: '2025-01-01', w: 50 }]
    s.active.massPrompt = 'pending'
  })
  await act(async () => root.render(<App />))
  type(dialog().querySelector('input'), '80')
  click('Save')
  expect(useUI.getState().sheets).toHaveLength(2)
  if (change === 'owner') localStorage.setItem('gym_owner', 'other')
  if (change === 'readiness') act(() => useStore.setState({ ready: false }))
  if (change === 'workout') act(() => useStore.getState().update(s => { s.active.id = 'new' }))
  act(() => [...host.querySelectorAll('.center button')].find(b => b.textContent === 'Save as typed').click())
  expect(active().massPrompt).toBe('pending')
  expect(useStore.getState().S.bodyweight.map(r => r.w)).toEqual([50])
})
