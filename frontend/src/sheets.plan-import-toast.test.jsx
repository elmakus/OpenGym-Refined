// @vitest-environment happy-dom
// Importing a one-routine plan file toasted "Added 1 routines to your plan" (QA copy): the
// sheet's summary line already picked the singular, the toast after the merge did not.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { planImportSheet } from './sheets.jsx'
import { openRoutinePayload } from './components/RoutineShare.jsx'
import { encodePayload } from './lib/routine-link.js'
import { parsePlan } from './lib/plan-share.js'
import { EXDB } from './lib/exercises.ts'

const clone = v => JSON.parse(JSON.stringify(v))
const ids = EXDB.filter(e => e.bp !== 'cardio').slice(0, 2).map(e => e.id)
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
const buttonFor = (host, label) => [...host.querySelectorAll('button')].find(b => b.textContent === label)
const bundleOf = routines => parsePlan({ opengym_plan: 1, unit: 'kg', week: {}, routines, customEx: [] }, 'kg')
const routine = (id, name) => ({ id, name, emoji: null, ex: [{ id: ids[0], sets: 3, reps: 8, weight: 40 }] })

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  useUI.setState({ sheets: [], toastMsg: '' })
  document.body.innerHTML = ''
  const S = clone(useStore.getState().S)
  S.routines = []
  S.week = {}
  useStore.setState({ S, user: null })
})
afterEach(() => { act(() => { mounted.splice(0).forEach(r => r.unmount()) }) })

describe('Plan import sheet — the toast counts what it added', () => {
  it('says "1 routine" for a single routine', () => {
    planImportSheet(bundleOf([routine('a', 'Push')]))
    const host = renderTop()
    act(() => { buttonFor(host, 'Add to my plan').click() })
    expect(useStore.getState().S.routines).toHaveLength(1)
    expect(useUI.getState().toastMsg).toBe('Added 1 routine to your plan')
  })

  it('keeps the plural for several', () => {
    planImportSheet(bundleOf([routine('a', 'Push'), routine('b', 'Pull')]))
    const host = renderTop()
    act(() => { buttonFor(host, 'Add to my plan').click() })
    expect(useUI.getState().toastMsg).toBe('Added 2 routines to your plan')
  })
})

it('refuses a remapped conflict before writing customs, schedule, stamps or success', () => {
  const existing = { id: 'a', name: 'Pull', ex: [{ id: '0017', sets: 3, repsMin: 10, reps: 15, members: [{ id: '0652' }, { id: '2330' }] }] }
  useStore.getState().update(s => { s.routines.push(existing); s.week[1] = ['a'] })
  const before = useStore.getState().S
  const bundle = parsePlan({ opengym_plan: 1, week: { 3: ['b'] }, customEx: [{ id: 'c', n: 'Synthetic' }],
    routines: [{ id: 'b', name: 'Reserved', ex: [{ id: 'c', sets: 3, reps: 5 }, { id: '2330', sets: 4, repsMin: 10, reps: 15 }] }] })
  planImportSheet(bundle)
  const host = renderTop()
  act(() => host.querySelector('[role=switch]').click())
  act(() => buttonFor(host, 'Add to my plan').click())
  expect(useStore.getState().S).toBe(before)
  expect(useUI.getState().sheets).toHaveLength(1)
  expect(useUI.getState().toastMsg).toContain('10–15 conflicts with Pull')
})

it('rejects a stale file decision after a new owner appears', () => {
  planImportSheet(bundleOf([routine('a', 'Push')]))
  const host = renderTop()
  useStore.setState({ user: { id: 'other' } })
  const next = useStore.getState().S
  act(() => buttonFor(host, 'Add to my plan').click())
  expect(useStore.getState().S).toBe(next)
})

it('the link preview also refuses two custom members resolving to the same exercise', async () => {
  const before = useStore.getState().S
  const payload = await encodePayload({ opengym_plan: 1,
    routines: [{ id: 'r', name: 'Pair', ex: [{ id: '0025', sets: 3, reps: 8, members: [{ id: 'a' }, { id: 'b' }] }] }],
    customEx: ['a', 'b'].map(id => ({ id, n: 'Same', bp: 'back', eq: 'cable' })),
  }, { compress: false })
  expect(await openRoutinePayload(payload)).toBe(true)
  const host = renderTop()
  act(() => buttonFor(host, 'Add to my routines').click())
  expect(useStore.getState().S).toBe(before)
  expect(useUI.getState().sheets).toHaveLength(1)
  expect(useUI.getState().toastMsg).toContain('already in this plan')
})
