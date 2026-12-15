// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App, { widgetLinkDeps } from './App.jsx'
import { buildSessionEntries } from './lib/session-start.js'
import { runWidgetLink } from './lib/widget-links.js'
import { discardWorkoutNow, finishWorkoutNow, finishWorkoutSheet } from './sheets.jsx'
import { massAt } from './lib/work-evidence.ts'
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
  for (const bad of ['', '5e0', '-50']) {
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

it('rechecks the stored owner before accepting a large-change confirmation', async () => {
  useStore.getState().update(s => {
    s.bodyweight = [{ d: '2025-01-01', w: 50 }]
    s.active.massPrompt = 'pending'
  })
  await act(async () => root.render(<App />))
  type(dialog().querySelector('input'), '80')
  click('Save')
  expect(useUI.getState().sheets).toHaveLength(2)
  localStorage.setItem('gym_owner', 'other')
  act(() => [...host.querySelectorAll('.center button')].find(b => b.textContent === 'Save as typed').click())
  expect(active().massPrompt).toBe('pending')
  expect(useStore.getState().S.bodyweight.map(r => r.w)).toEqual([50])
})
