// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { EXDB, EXIDX } from './lib/exercises.ts'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { exConfigSheet, exercisePicker, swapActiveWorkoutToBackup } from './sheets.jsx'
import { exerciseNameFor } from './lib/i18n.js'
import { exerciseNameText } from './lib/format.ts'
import { buildCombinedEntries } from './lib/session-merge.js'

/* Planned substitutes (Discord "Substitutions for a routine"): picked in the routine editor's
   exercise sheet, offered first by the swap picker, kept by every sheet that saves the slot. */
const ex = EXDB.find(e => e.id === '0025')
const mounted = []
function render(sheet) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push([root, host])
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const row = (host, title) => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)
const save = host => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save').click()

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  useUI.setState({ sheets: [] })
  useStore.setState(s => ({ S: { ...s.S, unit: 'kg', restSec: 120 } }))
  document.body.innerHTML = ''
})
afterEach(() => { act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

describe('the routine editor\'s exercise sheet', () => {
  it('shows the backups and keeps them on save; without any, no field', () => {
    const onSave = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps', subs: ['0047', '0289'] }, onSave, null, null, null, null, undefined, { backups: true })
    const host = render(useUI.getState().sheets.at(-1))
    expect(row(host, 'Backups').querySelector('.lrow-v').textContent).toBe('2')
    expect(row(host, 'Backups').textContent).toContain(exerciseNameFor(EXIDX['0047']))
    act(() => save(host))
    expect(onSave.mock.calls[0][0].subs).toEqual(['0047', '0289'])

    const none = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps' }, none, null, null, null, null, undefined, { backups: true })
    const second = render(useUI.getState().sheets.at(-1))
    act(() => save(second))
    expect('subs' in none.mock.calls[0][0]).toBe(false)
  })

  it('adds one from the library and removes one', () => {
    const onSave = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps', subs: ['0047'] }, onSave, null, null, null, null, undefined, { backups: true })
    const host = render(useUI.getState().sheets.at(-1))
    act(() => row(host, 'Backups').click())
    const sheet = render(useUI.getState().sheets.at(-1))
    // The name in a sentence is title-cased like everywhere else it is shown (QA v1.4.2).
    expect(sheet.querySelector('h3').textContent).toBe('Backups for ' + exerciseNameText(ex))
    expect(sheet.querySelector('h3').textContent).toBe('Backups for Barbell Bench Press')
    act(() => [...sheet.querySelectorAll('button')].find(b => b.textContent === 'Add a backup').click())
    const picker = render(useUI.getState().sheets.at(-1))
    const name = exerciseNameFor(EXIDX['0289'])
    act(() => [...picker.querySelectorAll('.chip')].find(c => c.textContent === 'All').click())
    const input = picker.querySelector('input.input')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const pick = [...picker.querySelectorAll('.item')].find(el => el.querySelector('.tt')?.textContent === name)
    act(() => pick.querySelector('.tap-main').click())
    act(() => [...sheet.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Remove “' + exerciseNameText(EXIDX['0047']) + '”').click())
    act(() => save(host))
    expect(onSave.mock.calls[0][0].subs).toEqual(['0289'])
  })

  it('suggests a few backups to add in one tap, no Coach needed (#1003)', () => {
    const onSave = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps' }, onSave, null, null, null, null, undefined, { backups: true })
    const host = render(useUI.getState().sheets.at(-1))
    act(() => row(host, 'Backups').click())
    const sheet = render(useUI.getState().sheets.at(-1))
    const adds = [...sheet.querySelectorAll('button')].filter(b => /^Add “.*” as a backup$/.test(b.getAttribute('aria-label') || ''))
    expect(adds.length).toBe(3)
    const first = adds[0].getAttribute('aria-label').slice(5, -13)
    act(() => adds[0].click())
    // Added to the list, and no longer suggested.
    expect([...sheet.querySelectorAll('.backup-open .lrow-t')].map(n => n.textContent)).toEqual([first])
    expect([...sheet.querySelectorAll('button')].some(b => b.getAttribute('aria-label') === 'Add “' + first + '” as a backup')).toBe(false)
    act(() => save(host))
    expect(onSave.mock.calls[0][0].subs).toHaveLength(1)
    expect(onSave.mock.calls[0][0].subs[0]).not.toBe('0025')
  })

  it('a tap on a backup sets its own plan, saved with the slot (#978)', () => {
    const onSave = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps', subs: ['0047'] }, onSave, null, null, null, null, undefined, { backups: true })
    const host = render(useUI.getState().sheets.at(-1))
    act(() => row(host, 'Backups').click())
    const sheet = render(useUI.getState().sheets.at(-1))
    const open = sheet.querySelector('.backup-open')
    expect(open.textContent).toContain('Same plan as this exercise')
    act(() => open.click())
    // The backup's own settings, opened on the slot's plan carried over: a real form, not a read view.
    const cfg = render(useUI.getState().sheets.at(-1))
    expect(cfg.textContent.toLowerCase()).toContain(exerciseNameText(EXIDX['0047']).toLowerCase())
    const plus = [...cfg.querySelectorAll('button')].find(b => /increase|more|\+/i.test(b.getAttribute('aria-label') || b.textContent))
    expect(plus).toBeTruthy()
    act(() => save(cfg))
    expect(sheet.querySelector('.backup-open').textContent).not.toContain('Same plan as this exercise')
    act(() => save(host))
    const saved = onSave.mock.calls[0][0]
    expect(saved.subs).toEqual(['0047'])
    expect(saved.subCfg['0047']).toMatchObject({ sets: 3, reps: 8 })
    expect(saved.subCfg['0047'].id).toBeUndefined()
  })

  it('elsewhere (a workout\'s own sheet) the row is not offered, and the backups still survive a save', () => {
    const onSave = vi.fn()
    exConfigSheet(ex, { sets: 3, reps: 8, weight: 60, mode: 'reps', subs: ['0047'] }, onSave)
    const host = render(useUI.getState().sheets.at(-1))
    expect(row(host, 'Backups')).toBeUndefined()
    act(() => save(host))
    expect(onSave.mock.calls[0][0].subs).toEqual(['0047'])
  })
})

describe('the swap picker', () => {
  it('lists the slot\'s backups first, and leaves them out while searching', () => {
    exercisePicker(() => {}, { title: 'Swap exercise', like: '0025', backups: ['0289', 'gone'] })
    const host = render(useUI.getState().sheets.at(-1))
    const heads = [...host.querySelectorAll('h4.sec')].map(h => h.textContent)
    // then the suggested substitutes (#674), which leave out what is already a backup
    expect(heads.slice(0, 2)).toEqual(['Your backups', 'Suggested substitutes'])
    const first = host.querySelector('h4.sec').nextElementSibling
    expect(first.textContent).toContain(exerciseNameFor(EXIDX['0289']))
    const suggested = host.querySelector('section[aria-label="Suggested substitutes"]')
    expect(suggested.textContent).not.toContain(exerciseNameFor(EXIDX['0289']))
  })
  it('no backups, no section', () => {
    exercisePicker(() => {}, { title: 'Swap exercise', like: '0025' })
    const host = render(useUI.getState().sheets.at(-1))
    expect([...host.querySelectorAll('h4.sec')].map(h => h.textContent)).not.toContain('Your backups')
  })
})

describe('one tap from the exercise menu (#649)', () => {
  const slot = { id: '0025', mode: 'reps', sets: 4, reps: 6, weight: 80, restSec: 150, subs: ['0047', '0289'] }
  const install = (done = false) => useStore.setState(s => ({ S: { ...s.S, workouts: [], routines: [{ id: 'r', name: 'Push', ex: [slot] }],
    active: { id: 'a', d: '2026-10-24', start: Date.now(), routineId: 'r', name: 'Push', cur: 0,
      entries: [{ id: '0025', rid: 'r', target: { ...slot }, plan: null, sets: [{ w: 80, r: 6, done }] }] } } }))

  it('puts the backup in the slot with the slot\'s plan, and swapping back is one tap too', () => {
    install()
    swapActiveWorkoutToBackup(0, '0047')
    let entry = useStore.getState().S.active.entries[0]
    expect(entry.id).toBe('0047')
    expect(entry.rid).toBe('r')
    expect(entry.target).toMatchObject({ sets: 4, reps: 6, restSec: 150, subs: ['0025', '0289'] })
    expect(entry.sets.filter(x => !x.warm)).toHaveLength(4)
    swapActiveWorkoutToBackup(0, '0025')
    entry = useStore.getState().S.active.entries[0]
    expect(entry.id).toBe('0025')
    expect(entry.target.subs).toEqual(['0047', '0289'])
    // The routine itself is untouched: the swap is today's.
    expect(useStore.getState().S.routines[0].ex[0]).toEqual(slot)
  })

  it('does not turn a withdrawn backup into a free swap', () => {
    install()
    const before = useStore.getState().S.active
    useStore.getState().update(s => { s.active.entries[0].target.subs = ['0289'] })
    const current = useStore.getState().S
    swapActiveWorkoutToBackup(0, '0047', before)
    expect(useStore.getState().S).toBe(current)
  })
  it('keeps per-limb bounds, superset and row rests through a paired backup and back', () => {
    const context = { sg: 'pair', sgRest: 90, sgGap: 10, restSec: 95, nextRestOff: true, sideRestSec: 5 }
    const source = { ...slot, ...context, sets: 2, repsMin: 8, reps: 12, subs: ['1952'],
      subCfg: { '1952': { side: true, sets: 4, reps: 30, repsMin: 20, restSec: 30 } } }
    const r = { id: 'main', name: 'Main', ex: [source, { id: '0043', sets: 2, reps: 8, sg: 'pair' }] }
    const start = Date.now()
    const S = { ...useStore.getState().S, workouts: [], routines: [r],
      active: { id: 'today', start, exposureStart: start, routineIds: [r.id], cur: 0 } }
    S.active.entries = buildCombinedEntries(S, [r.id]).entries
    const rests = [0, 75]
    S.active.entries[0].sets.forEach((s, i) => { s.restSec = rests[i] })
    useStore.setState({ S })
    for (const [id, multiplier, swapFrom] of [['1952', 2, ['0025']], ['0025', 1, ['0025', '1952']]]) {
      swapActiveWorkoutToBackup(0, id)
      const { active, routines } = useStore.getState().S
      expect(active.entries[0]).toMatchObject({ id, rid: 'main', sg: 'pair', sessionOnly: true, swapFrom,
        target: { ...context, sets: 2, repsMin: 8 * multiplier, reps: 12 * multiplier } })
      expect(active.entries[0].sets.map(s => s.restSec)).toEqual(rests)
      expect(active.entries[1]).toEqual(S.active.entries[1])
      expect(routines).toEqual([r])
    }
  })
  it('refuses a backup when a set is logged', () => {
    install(true)
    swapActiveWorkoutToBackup(0, '0047')
    expect(useStore.getState().S.active.entries[0].id).toBe('0025')
    expect(useUI.getState().sheets.length).toBe(0)
  })
})
