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
import { exConfigSheet, exercisePicker } from '../sheets.jsx'
import { ROUTINE_POLICIES } from '../lib/progression.ts'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
vi.mock('../sheets.jsx', () => ({ glyphPicker: vi.fn(), exercisePicker: vi.fn(), exConfigSheet: vi.fn(), confirmSheet: vi.fn() }))
vi.mock('../components/Media.jsx', () => ({ Thumb: () => null }))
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
  const top = () => mount(useUI.getState().sheets.at(-1).render(() => {}))
  const byText = (el, text) => [...el.querySelectorAll('button')].find(b => b.textContent === text)
  click(host.querySelector('[data-row-open]'))
  act(() => exConfigSheet.mock.calls.at(-1)[8].onGroup())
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
  expect(slot().restSec).toBe(75)
  expect(host.querySelectorAll('[data-routine-row]')).toHaveLength(1)
  click(host.querySelector('[data-row-open]'))
  const edit = top()
  click(edit.querySelector('[data-edit-member]'))
  act(() => exConfigSheet.mock.calls.at(-1)[2]({ sets: 4, reps: 15, repsMin: 10, restSec: 100, inc: 1, prog: 'adp' }))
  click(byText(edit, 'Save'))
  expect(slot()).toMatchObject({ sets: 4, restSec: 100, inc: 1 })
  click(host.querySelector('[data-row-open]'))
  click(top().querySelector('[data-ungroup]'))
  expect(slot().members).toBeUndefined()
  expect(slot().id).toBe('0017')
})
