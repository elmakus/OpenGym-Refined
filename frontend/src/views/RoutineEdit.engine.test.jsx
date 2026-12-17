// @vitest-environment happy-dom
// The routine's own progression picker offers the rules a whole routine can follow
// (ROUTINE_POLICIES): 5/3/1 and accumulation / intensification need a training max per lift and
// are picked per exercise. A 5/3/1 slot saved from the exercise sheet lands in the routine whole.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RoutineEdit from './RoutineEdit.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { bindUI } from '../components/ui.jsx'
import { exConfigSheet, exercisePicker, glyphPicker } from '../sheets.jsx'
import { buildSessionEntries } from '../lib/session-start.js'
import { ROUTINE_POLICIES } from '../lib/progression.ts'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
vi.mock('../sheets.jsx', async original => ({ ...await original(), glyphPicker: vi.fn(), exercisePicker: vi.fn(), exConfigSheet: vi.fn() }))
vi.mock('../components/Media.jsx', () => ({ default: () => null, Thumb: () => null }))
vi.mock('../components/BodyMap.jsx', () => ({ default: () => null }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const roots = []
function mount(node) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push([root, host])
  act(() => root.render(node))
  return host
}
function renderRoutine(routine) {
  const S = clone(DEF)
  S.routines = [{ id: 'r1', name: 'Push', emoji: 'dumbbell', ex: [], ...routine }]
  useStore.setState({ S, user: null })
  return mount(<MemoryRouter initialEntries={['/routine/r1']}><Routes><Route path="/routine/:id" element={<RoutineEdit />} /></Routes></MemoryRouter>)
}
const rowTitled = (host, title) => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)

beforeEach(() => { localStorage.clear(); bindUI(useUI); useUI.setState({ sheets: [] }); exConfigSheet.mockClear() })
afterEach(() => { act(() => { roots.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

describe('routine editor and the training-max rules', () => {
  it('the routine picker excludes 5/3/1 and accumulation / intensification', () => {
    expect(ROUTINE_POLICIES).not.toContain('wendler')
    expect(ROUTINE_POLICIES).not.toContain('accumulation')
    const host = renderRoutine({})
    act(() => rowTitled(host, 'Progression').click())
    const sheet = useUI.getState().sheets.at(-1)
    const picker = mount(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
    const names = [...picker.querySelectorAll('button.lrow .lrow-t')].map(el => el.textContent)
    expect(names).toContain('Linear progression')
    expect(names).not.toContain('5/3/1')
    expect(names).not.toContain('Accumulation / intensification')
  })

  it('a 5/3/1 slot from the sheet saves prog, tm and tmU', () => {
    const host = renderRoutine({ ex: [{ id: '0025', sets: 3, reps: 5, weight: 60 }] })
    act(() => host.querySelector('.item-open').click())
    act(() => exConfigSheet.mock.calls.at(-1)[2]({ sets: 3, mode: 'reps', reps: 5, weight: 60, prog: 'wendler', tm: 100, tmU: 'kg' }))
    expect(useStore.getState().S.routines[0].ex[0]).toEqual({ id: '0025', sets: 3, mode: 'reps', reps: 5, weight: 60, prog: 'wendler', tm: 100, tmU: 'kg' })
  })

  it('a TM emptied in the sheet is gone from the slot', () => {
    const host = renderRoutine({ ex: [{ id: '0025', sets: 3, reps: 5, weight: 60, prog: 'wendler', tm: 100, tmU: 'kg' }] })
    act(() => host.querySelector('.item-open').click())
    act(() => exConfigSheet.mock.calls.at(-1)[2]({ sets: 3, mode: 'reps', reps: 5, weight: 60, prog: 'wendler' }))
    const slot = useStore.getState().S.routines[0].ex[0]
    expect('tm' in slot).toBe(false)
    expect('tmU' in slot).toBe(false)
  })

  it('the row reads the rule\'s own numbers for the next week, not the slot\'s sets (QA 1.4.7)', () => {
    const host = renderRoutine({ ex: [{ id: '0025', sets: 4, reps: 8, weight: 60, prog: 'wendler', tm: 100, tmU: 'kg' }] })
    expect(host.querySelector('.item-open .ss').textContent).toBe('3 × 5+ · TM 100 kg')
    act(() => useStore.getState().update(s => {
      s.workouts = [{ id: 'w1', d: '2026-12-01', start: 1, entries: [{ id: '0025', target: { prog: 'wendler', tm: 100, tmU: 'kg', wk: 0, sets: 3, reps: 5 }, planned: { sets: 4, reps: 8, tm: 100 }, sets: [{ w: 65, r: 5, done: true }] }] }]
    }))
    expect(host.querySelector('.item-open .ss').textContent).toBe('3 × 3+ · TM 100 kg')
  })
})

it('creates, reorders, configures and dissolves a three-exercise group in one slot', async () => {
  const { EXIDX } = await import('../lib/exercises.ts')
  const host = renderRoutine({ ex: [{ id: '0017', sets: 3, repsMin: 10, reps: 15, restSec: 75 }] })
  const slot = () => useStore.getState().S.routines[0].ex[0]
  const click = el => act(() => el.click())
  const top = () => {
    const sheet = useUI.getState().sheets.at(-1)
    return mount(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
  }
  const byText = (el, text) => [...el.querySelectorAll('button')].find(b => b.textContent === text)
  click(host.querySelector('[data-row-open]'))
  act(() => exConfigSheet.mock.calls.at(-1)[8].onGroup({ sets: 4, repsMin: 10, reps: 15, restSec: 75, prog: 'steady' }))
  const form = top()
  exercisePicker.mockReturnValue({ close: vi.fn() })
  for (const id of ['0652', '2330']) {
    click(byText(form, 'Add exercise'))
    act(() => exercisePicker.mock.calls.at(-1)[0](EXIDX[id]))
  }
  click(form.querySelectorAll('[data-member-up]')[1])
  click(byText(form, 'Save'))
  expect(slot().members.map(m => m.id)).toEqual(['2330', '0652'])
  expect(slot().members[0].prog).toBe('adp')
  expect(slot().members[0].sets).toBeUndefined()
  expect(slot()).toMatchObject({ sets: 4, restSec: 75, prog: 'steady' })
  expect(host.querySelectorAll('[data-routine-row]')).toHaveLength(1)
  click(host.querySelector('[data-row-open]'))
  const edit = top()
  click(edit.querySelector('[data-edit-member]'))
  expect(exConfigSheet.mock.calls.at(-1)[1]).toMatchObject({ sets: 4, reps: 15, repsMin: 10, restSec: 75 })
  act(() => exConfigSheet.mock.calls.at(-1)[2]({ sets: 3, reps: 12, repsMin: 8, restSec: 100, inc: 1, prog: 'adp' }))
  click(rowTitled(edit, 'Rest for this exercise'))
  click([...top().querySelectorAll('.menu-item')].find(b => b.textContent.includes('No timer')))
  click(byText(edit, 'Save'))
  expect(slot()).toMatchObject({ sets: 4, restOff: true, repsMin: 10, reps: 15, inc: 1 })
  expect(slot().restSec).toBeUndefined()
  const { S } = useStore.getState()
  const [entry] = buildSessionEntries(S, S.routines[0])
  expect(entry.target).toMatchObject({ sets: 4, restOff: true })
  expect(entry.planned).toMatchObject({ repsMin: 10, reps: 15 })
  click(host.querySelector('[data-row-open]'))
  const editor = top()
  const disband = editor.querySelector('[data-ungroup]')
  expect(disband.classList.contains('danger')).toBe(true)
  click(disband)
  expect(useStore.getState().S).toBe(S)
  const warning = top()
  expect(warning.textContent).toContain('The other two stages will be removed.')
  click(byText(warning, 'Cancel'))
  expect(useStore.getState().S).toBe(S)
  const remove = byText(editor, 'Remove from routine')
  click(remove)
  const deletion = top()
  expect(deletion.textContent).toContain('all three exercises')
  expect(useStore.getState().S).toBe(S)
  click(byText(deletion, 'Cancel'))
  expect(useStore.getState().S).toBe(S)
  click(remove)
  click(byText(top(), 'Remove from routine'))
  expect(slot()).toBeUndefined()
  expect(useUI.getState().toastMsg).toBe('“Exercise group” left the routine.')
  act(() => useUI.getState().runToastAction())
  expect(slot()).toEqual(S.routines[0].ex[0])
  click(host.querySelector('[data-row-open]'))
  click(top().querySelector('[data-ungroup]'))
  click(top().querySelector('.btn.danger'))
  expect(useUI.getState().toastMsg).toContain('Replaced with')
  expect(slot().members).toBeUndefined()
  expect(slot().id).toBe('0017')
})

it.each(['Add', 'Edit'])('passes the real %s form into the group draft without publishing a standalone slot', async action => {
  const { EXIDX } = await import('../lib/exercises.ts')
  const real = await vi.importActual('../sheets.jsx')
  exConfigSheet.mockImplementationOnce(real.exConfigSheet)
  exercisePicker.mockReturnValue({ close: vi.fn() })
  const slot = { id: '0017', sets: 3, repsMin: 10, reps: 15, restSec: 75 }
  const host = renderRoutine({ prog: 'steady', ex: action === 'Add' ? [] : [slot] })
  const before = useStore.getState().S
  const click = el => act(() => el.click())
  const top = () => {
    const sheet = useUI.getState().sheets.at(-1)
    return mount(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
  }
  const button = (form, text) => [...form.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  if (action === 'Add') {
    click(host.querySelector('[data-tour=routine-add]'))
    act(() => exercisePicker.mock.calls.at(-1)[0](EXIDX[slot.id], false))
  } else click(host.querySelector('[data-row-open]'))
  const config = top()
  const set = (form, label, value) => act(() => {
    const input = form.querySelector('input[aria-label="' + label + '"]')
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  set(config, 'Sets', '4')
  click(button(config, 'Exercise group'))
  const group = top()
  expect(group.textContent).toContain('Any order works')
  expect(group.querySelector('input[aria-label="Sets"]').value).toBe('4')
  if (action === 'Add') {
    set(group, 'Reps from', '10')
    set(group, 'Reps up to', '15')
  }
  for (const id of ['0652', '2330']) {
    expect(button(group, 'Save').disabled).toBe(true)
    click(button(group, 'Add exercise'))
    act(() => exercisePicker.mock.calls.at(-1)[0](EXIDX[id]))
  }
  expect(useStore.getState().S).toBe(before)
  click(button(group, 'Save'))
  const { S } = useStore.getState()
  expect(S.routines[0].ex).toMatchObject([{ id: slot.id, sets: 4, repsMin: 10, reps: 15, members: [{ id: '0652' }, { id: '2330', prog: 'adp' }] }])
  expect(S.routines[0].ex[0].prog).toBeUndefined()
  const entries = buildSessionEntries(S, S.routines[0])
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ id: '0017', planned: { sets: 4, policy: 'steady', repsMin: 10, reps: 15 } })
  if (action === 'Edit') expect(entries[0].target.restSec).toBe(75)
})

it('creates an identical reserved group through Add without a temporary standalone conflict', async () => {
  const { EXIDX } = await import('../lib/exercises.ts')
  const host = renderRoutine({})
  const first = { id: '0017', sets: 4, reps: 15, repsMin: 10, prog: 'adp', nextRestSec: 90 }
  act(() => useStore.getState().update(s => {
    s.routines.push({ id: 'r2', name: 'Pull', ex: [{ ...first, members: [{ id: '0652' }, { id: '2330' }] }] })
  }))
  const accepted = useStore.getState().S
  exercisePicker.mockReturnValue({ close: vi.fn() })
  act(() => host.querySelector('[data-tour=routine-add]').click())
  act(() => exercisePicker.mock.calls.at(-1)[0](EXIDX[first.id], false))
  act(() => exConfigSheet.mock.calls.at(-1)[8].onGroup(first))
  const sheet = useUI.getState().sheets.at(-1)
  const form = mount(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
  const click = label => act(() => [...form.querySelectorAll('button')].find(b => b.textContent === label).click())
  for (const id of ['2330', '0652']) {
    click('Add exercise')
    act(() => exercisePicker.mock.calls.at(-1)[0](EXIDX[id]))
  }
  click('Save')
  expect(useStore.getState().S).toBe(accepted)
  expect(useUI.getState().sheets.at(-1)).toBe(sheet)
  act(() => form.querySelectorAll('[data-member-up]')[1].click())
  click('Save')
  expect(useStore.getState().S.routines[0].ex).toMatchObject([{ ...first, members: [{ id: '0652' }, { id: '2330' }] }])
})

it('rejects a deferred edit after an account change even for identical routine and slot IDs', () => {
  const host = renderRoutine({ ex: [{ id: '0025', sets: 3, reps: 8 }] })
  act(() => host.querySelector('[data-row-open]').click())
  const save = exConfigSheet.mock.calls.at(-1)[2]
  act(() => useStore.setState({ user: { id: 'another' } }))
  const other = useStore.getState().S
  act(() => { save({ sets: 4, reps: 8 }) })
  expect(useStore.getState().S).toBe(other)
})

it('refuses a stale icon choice after a profile switch', () => {
  const host = renderRoutine({})
  act(() => host.querySelector('[aria-label="Pick an icon"]').click())
  const [, pick] = glyphPicker.mock.calls.at(-1)
  act(() => useStore.setState({ user: { id: 'another' } }))
  const before = useStore.getState().S
  act(() => { pick('star') })
  expect(useStore.getState().S).toBe(before)
})
