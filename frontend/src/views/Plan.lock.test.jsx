// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freshState, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { bindUI } from '../components/ui.jsx'
import { exOr } from '../lib/exercises.ts'
import { exerciseNameText } from '../lib/format.ts'
import Modals from '../components/Modals.jsx'
import Toast from '../components/Toast.jsx'
import Plan from './Plan.jsx'
import RoutineEdit from './RoutineEdit.jsx'

vi.mock('../lib/mobile.js', async original => ({ ...await original(), MOBILE: true, nativeSave: vi.fn() }))
vi.mock('../components/Media.jsx', () => ({ default: () => null, Thumb: () => null }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root, nav
const state = () => useStore.getState().S
const find = selector => host.querySelector(selector)
const button = label => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label)
const click = el => act(() => el.click())
const unlock = () => click(button('Unlock editing'))
const lock = () => click(button('Done editing'))
const change = (input, value) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
function Pages() {
  nav = useNavigate()
  return <>
    <Routes>
      <Route path="/plan" element={<Plan />} />
      <Route path="/plan/r/:id" element={<RoutineEdit />} />
    </Routes>
    <Modals />
    <Toast />
  </>
}
const open = (path = '/plan/r/a') => act(() => root.render(<MemoryRouter initialEntries={[path]}><Pages /></MemoryRouter>))
beforeEach(() => {
  vi.stubGlobal('Capacitor', { getPlatform: () => 'android' })
  localStorage.clear()
  bindUI(useUI)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useUI.setState({ sheets: [], toastAction: null, toastMsg: '' })
  useStore.setState({ user: null, S: { ...freshState(), week: { 1: ['a'] }, routines: [
    { id: 'a', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 10 }] },
    { id: 'b', name: 'Pull', ex: [{ id: '0017', sets: 2, reps: 12, repsMin: 8, members: [{ id: '0652' }, { id: '2330' }] }] },
  ] } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('starts readable but locked before the bridge is ready, accepts sync and grants two consecutive sheet saves with one tap', () => {
  vi.stubGlobal('Capacitor', undefined)
  open()
  const name = () => find('[data-tour="routine-name"]')
  const before = state()
  expect(name().value).toBe('Push')
  expect(name().disabled).toBe(true)
  change(name(), 'Oops')
  click(find('[data-routine-fav]'))
  expect(state()).toBe(before)
  expect(find('[data-drag-handle]')).toBeNull()
  expect(button('Copy routine')).toBeUndefined()
  expect(button('Print / Save as PDF').disabled).toBe(false)
  act(() => useStore.getState().update(s => { s.routines[0].name = 'Push synced'; s.routines[0].note = 'Hello' }))
  expect(name().value).toBe('Push synced')
  expect(find('[data-routine-note]').value).toBe('Hello')
  const synced = state()
  unlock()
  expect(state()).toBe(synced)
  for (const sets of [4, 5]) {
    click(find('[data-row-open]'))
    window.dispatchEvent(new Event('blur'))
    click(find('.sheet [aria-label="Sets: Increase"]'))
    click(button('Save'))
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(state().routines[0].ex[0].sets).toBe(sets)
  }
  lock()
  expect(name().disabled).toBe(true)
  expect(name().value).toBe('Push synced')
})

it('does not let an old Save, group confirmation or Undo use a later unlock', () => {
  open()
  unlock()
  click(find('[data-row-open]'))
  click(find('.sheet [aria-label="Sets: Increase"]'))
  const before = state()
  lock()
  unlock()
  click(button('Save'))
  expect(state()).toBe(before)
  act(() => useUI.getState().closeAll())
  click(find('[data-row-open]'))
  click(button('Remove from routine'))
  const undo = useUI.getState().toastAction.run
  expect(state().routines[0].ex).toHaveLength(0)
  act(() => nav('/plan/r/b'))
  expect(button('Unlock editing')).toBeTruthy()
  unlock()
  click(find('[data-row-open]'))
  click(find('[data-ungroup]'))
  expect(useUI.getState().sheets).toHaveLength(2)
  const after = state()
  act(() => nav('/plan/r/a'))
  unlock()
  act(() => undo())
  click([...host.querySelectorAll('button')].find(b => b.textContent.includes('Keep only')))
  expect(state()).toBe(after)
  expect(state().routines[1].ex[0].members).toHaveLength(2)
})

it('uses a separate collection grant for the week and list, revoked across opening and leaving a routine', () => {
  open('/plan')
  const monday = () => find('[data-day="1"]')
  expect(monday().textContent).toContain('Push')
  click(monday())
  expect(useUI.getState().sheets).toHaveLength(0)
  unlock()
  click(monday())
  click([...host.querySelectorAll('.menu-item')].find(x => x.textContent.includes('Pull')))
  expect(state().week[1]).toEqual(['a', 'b'])
  const after = state()
  lock()
  unlock()
  click(find('.sheet .menu-item'))
  expect(state()).toBe(after)
  act(() => useUI.getState().closeAll())
  click(button('Routines'))
  expect(button('New routine')).toBeTruthy()
  click(find('.plan-routine'))
  expect(button('Unlock editing')).toBeTruthy()
  unlock()
  act(() => nav(-1))
  expect(button('Unlock editing')).toBeTruthy()
  expect(button('New routine')).toBeUndefined()
  expect(find('.swrow-item')).toBeNull()
  click(find('.plan-routine'))
  expect(button('Unlock editing')).toBeTruthy()
})

it('does not weaken the active routine lock, nor restore the grant when the workout ends', () => {
  open()
  unlock()
  act(() => useStore.getState().update(s => { s.active = { id: 'w', routineId: 'a', entries: [] } }))
  expect(host.textContent).toContain('Finish the current workout first.')
  expect(button('Unlock editing')).toBeUndefined()
  act(() => useStore.getState().update(s => { s.active = null }))
  expect(button('Unlock editing')).toBeTruthy()
})

it('revokes a folder sheet on an owner change even if the previous owner comes back', () => {
  open()
  unlock()
  click([...host.querySelectorAll('button.lrow')].find(b => b.textContent.includes('Folder')))
  change(find('.sheet [aria-label="Folder name"]'), 'Archive')
  const before = state()
  act(() => useStore.setState({ user: { id: 'other' } }))
  expect(button('Unlock editing')).toBeTruthy()
  act(() => useStore.setState({ user: null }))
  unlock()
  click(button('Save'))
  expect(state()).toBe(before)
})

const swipeCopy = () => {
  const row = find('.swrow')
  for (const [type, x] of [['pointerdown', 80], ['pointermove', 250], ['pointerup', 250]]) {
    act(() => row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, clientX: x })))
  }
  click(row)  // the click following a swipe is swallowed
  act(() => vi.advanceTimersByTime(250))
}

const openLoop = () => {
  useStore.getState().update(s => { s.scheduleMode = 'rotation'; s.rotation = { id: 'r', sequence: ['a', 'b'] } })
  open('/plan')
  unlock()
  click(button('Edit'))
}
const removeFromLoop = () => click(find('.plan-minus[aria-label="Remove Push"]'))

it('offers to undo a copy while editing but not after Done editing or a new unlock', () => {
  vi.useFakeTimers()
  try {
    open('/plan')
    unlock()
    click(button('Routines'))
    const original = state().routines
    swipeCopy()
    expect(state().routines).toHaveLength(3)
    click(find('.toast-act'))
    expect(state().routines).toEqual(original)
    swipeCopy()
    const pending = useUI.getState().toastAction.run
    const copied = state()
    lock()
    expect(find('.toast-act')).toBeNull()
    unlock()
    act(() => pending())
    expect(state()).toBe(copied)
  } finally { vi.useRealTimers() }
})

it('offers to undo a loop removal while editing but not after leaving Plan', () => {
  openLoop()
  removeFromLoop()
  expect(state().rotation.sequence).toEqual(['b'])
  click(find('.toast-act'))
  expect(state().rotation.sequence).toEqual(['a', 'b'])
  removeFromLoop()
  const removed = state()
  act(() => nav('/plan/r/b'))
  expect(find('.toast-act')).toBeNull()
  expect(state()).toBe(removed)
})

it('leaves a newer, unrelated toast alone when editing ends', () => {
  openLoop()
  removeFromLoop()
  const run = vi.fn()
  act(() => useUI.getState().toast('Another operation', { action: 'Undo', onAction: run }))
  lock()
  click(find('.toast-act'))
  expect(run).toHaveBeenCalledOnce()
})

// The list's minus and swipe intentionally rely on Undo rather than a confirm dialog.
const deleteFromList = (name = 'Push') => {
  open('/plan')
  click(button('Routines'))
  unlock()
  click(button('Edit'))
  click(find(`button[aria-label="Delete ${name}"]`))
  expect(state().routines).toHaveLength(1)
  expect(find('.toast-act').textContent).toBe('Undo')
}

it.each(['Done editing', 'leaving Plan'])('can undo a committed deletion after %s, without unlocking', exit => {
  const day = '2099-01-03'
  act(() => useStore.getState().update(s => { s.dayPlan[day] = 'a' }))
  const before = state()
  deleteFromList()
  if (exit === 'Done editing') lock()
  else act(() => nav('/plan/r/b'))
  expect(button('Unlock editing')).toBeTruthy()
  expect(state().week[1]).toBeUndefined()
  // A subsequent change to the same date wins; Undo still recovers the routine and its weekday.
  act(() => useStore.getState().update(s => { s.dayPlan[day] = 'b' }))
  click(find('.toast-act'))
  expect(state().routines).toEqual(before.routines)
  expect(state().week).toEqual(before.week)
  expect(state().dayPlan[day]).toBe('b')
  expect(button('Unlock editing')).toBeTruthy()
  expect(find('.toast-act')).toBeNull()
})

it('does not let the deletion Undo restore a routine for another account', () => {
  deleteFromList()
  act(() => useStore.setState({ user: { id: 'other' } }))
  const before = state()
  click(find('.toast-act'))
  expect(state()).toBe(before)
  expect(useUI.getState().toastMsg).toBe('Too late, that one’s gone')
})

it('leaves a newer copy restored by another device untouched', () => {
  const original = state().routines[0]
  deleteFromList()
  lock()
  act(() => useStore.getState().update(s => { s.routines.push({ ...original, name: 'Remote restore' }) }))
  const before = state()
  click(find('.toast-act'))
  expect(state()).toBe(before)
  expect(useUI.getState().toastMsg).toBe('It’s already back.')
})

it('does not Undo a routine deletion that now conflicts with a group reservation', () => {
  deleteFromList('Pull')
  lock()
  act(() => useStore.getState().update(s => { s.routines[0].ex.push({ id: '0017', sets: 2, reps: 12, repsMin: 8 }) }))
  const before = state()
  click(find('.toast-act'))
  expect(state()).toBe(before)
  expect(useUI.getState().toastMsg).toContain('8–12 conflicts with Push')
})

it('checks the grant from file selection, not the one when the file finishes reading', () => {
  let reader
  vi.stubGlobal('FileReader', class { readAsText() { reader = this } })
  open('/plan')
  expect(find('input[type=file]')).toBeNull()
  unlock()
  const picker = find('input[type=file]')
  Object.defineProperty(picker, 'files', { value: [{}], writable: true })
  act(() => picker.dispatchEvent(new Event('change', { bubbles: true })))
  lock()
  unlock()
  const before = state()
  reader.result = JSON.stringify({ opengym_plan: 1, unit: 'kg', week: {}, customEx: [],
    routines: [{ id: 'f', name: 'Test', ex: [{ id: '0025', sets: 3, reps: 8 }] }] })
  act(() => reader.onload())
  click(button('Add to my plan'))
  expect(state()).toBe(before)
  expect(useUI.getState().toastMsg).toBe('')
})

it.each([['a', ['0025']], ['b', ['0017', '0652', '2330']]])('shows all planned exercises in %s without granting an edit', (id, ids) => {
  useStore.getState().update(s => { s.routines.find(r => r.id === id).ex[0].restSec = 120 })
  open('/plan/r/' + id)
  const before = state()
  const row = find('[data-row-open]')
  expect(row.matches(':disabled') || !!row.closest('fieldset[disabled]')).toBe(false)
  click(row)
  const sheet = find('.sheet')
  const items = [...sheet.querySelectorAll('.item')]
  expect(items).toHaveLength(ids.length)
  ids.forEach((member, i) => {
    expect(items[i].textContent).toContain(exerciseNameText(exOr(member)))
    expect(items[i].textContent).toContain(ids.length > 1 ? '2 × 8–12' : '3 × 10')
  })
  expect(sheet.textContent).toContain('2:00')
  expect(sheet.querySelector('input, textarea, [role=switch]')).toBeNull()
  expect([...sheet.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Close'])
  click(button('Close'))
  expect(button('Unlock editing')).toBeTruthy()
  expect(state()).toBe(before)
})

it('shows the Time + load range in the locked routine without allowing edits', () => {
  act(() => useStore.getState().update(s => {
    s.routines[0].ex = [{ id: '0463', mode: 'time', prog: 'time-load', sets: 2,
      sec: 30, secMax: 60, inc: 5, timeLoadWeights: [0, 1, 1.25] }]
  }))
  open()
  click(find('[data-row-open]'))
  expect(find('.sheet').textContent).toContain('Time + load · 0:30–1:00')
  expect(button('Save')).toBeUndefined()
  expect(button('Unlock editing')).toBeTruthy()
})

it.each([
  ['0652', { reps: 8, repsMax: 12 }, /3 × 8–12/],
  ['1241', { bodyweight: true, side: true, reps: 16, repsMax: 24 }, /3 × 16–24 · 8–12\/side/],
  ['0025', { bodyweight: true, reps: 8, repsMax: 12 }, /3 × 8–12/],
  ['0652', { bodyweight: false, reps: 12, repsMin: 8, repsMax: 20 }, /3 × 8–12/],
  ['0652', { bodyweight: true, reps: 8 }, /3 × 8(?!–)/],
])('locked Android Details show the stored range without changing it (%s, %j)', (id, bounds, expected) => {
  const cfg = { id, mode: 'reps', sets: 3, ...bounds }
  useStore.getState().update(s => { s.routines[0].ex = [cfg] })
  const before = structuredClone(state().routines)
  open(); click(find('[data-row-open]'))
  const summary = find('.sheet .item .ss').textContent
  expect(summary).toMatch(expected)
  if (cfg.side) expect(summary).toMatch(/side/i)
  expect(state().routines).toEqual(before)
})
