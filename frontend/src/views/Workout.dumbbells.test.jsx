// @vitest-environment happy-dom
// Dumbbells on the workout screen: the weight column says what the number means when the exercise
// said (issue #474), and stays "Weight" for one-arm work and for everything as entered. With the
// dumbbells you own listed (#376), + and − walk from bell to bell.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { _setLangState, _setDetails } from '../lib/i18n-core.ts'
import { EXIDX, registerCustom } from '../lib/exercises.ts'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

const BENCH = '0289'   // dumbbell bench press
const ROW = '0292'     // dumbbell one arm bent-over row

const work = w => ({ w, r: 8, done: false })
const entry = (id, sets, target = {}) => ({ id, target: { sets: sets.length, reps: 8, mode: 'reps', ...target }, sets })

let root, container
beforeEach(() => { useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null }) })
afterEach(() => {
  if (root) act(() => root.unmount())
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  if (container) container.remove()
  root = container = null
})

function mount(entries, patch = {}) {
  const S = clone(DEF)
  S.unit = 'kg'
  S.workoutView = 'list'
  Object.assign(S, patch)
  S.active = { id: 'db-test', d: '2026-10-09', start: Date.now(), routineId: null, name: 'Dumbbells', bw: null, cur: 0, entries, workoutView: S.workoutView }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const heads = () => [...container.querySelectorAll('.sethead .w-sp')].map(el => el.textContent)

describe('dumbbell weight column', () => {
  it('the exercises used here are what the test assumes', () => {
    expect(EXIDX[BENCH].eq).toBe('dumbbell')
    expect(EXIDX[ROW].n).toMatch(/one arm/)
  })

  it('names the meaning the session logs in', () => {
    mount([entry(BENCH, [work(20)], { dbLoad: 'each' }), entry(BENCH, [work(40)], { dbLoad: 'total' })])
    expect(heads()).toEqual(['Each (kg)', 'Both (kg)'])
  })

  it('stays Weight as entered and for one-arm work', () => {
    mount([entry(BENCH, [work(20)]), entry(ROW, [work(30)], { dbLoad: 'each' })])
    expect(heads()).toEqual(['Weight (kg)', 'Weight (kg)'])
  })
})

const enter = (input, text) => act(() => {
  input.focus()
  Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const type = (input, text) => { enter(input, text); act(() => input.blur()) }
const rows = () => [...container.querySelectorAll('.setrow')]
const reps = i => rows()[i].querySelector('.r input')
const weight = i => rows()[i].querySelector('.w input')
const tick = i => act(() => rows()[i].querySelector('[role=checkbox]').click())
const sets = () => useStore.getState().S.active.entries[0].sets

describe('exercise technique on Cards', () => {
  const one = { id: 'demo-one', n: 'A', eq: 'dumbbell', custom: true, desc: 'Sample cue.' }
  const two = { id: 'demo-two', n: 'B', eq: 'dumbbell', custom: true, desc: '  ... ' }
  const control = () => [...container.querySelectorAll('button')].find(b => /Exercise technique|Technika wykonania/.test(b.textContent))
  const open = () => act(() => control().click())
  const start = (extra = {}) => {
    const customEx = [one, two]
    registerCustom(customEx)
    mount(customEx.map(ex => entry(ex.id, [work(10), work(10)])), { workoutView: 'cards', gifSize: 'off', customEx, ...extra })
  }
  const change = fn => act(() => useStore.getState().update(s => fn(s.active)))
  afterEach(() => {
    registerCustom([])
    _setLangState('en', {}, null, null, true, false)
    _setDetails({}, {}, null)
  })
  it('discloses custom text before the heading and survives logging and Undo, resetting after transitions', () => {
    start()
    expect(control().getAttribute('aria-expanded')).toBe('false')
    expect(control().compareDocumentPosition(container.querySelector('.exhd')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    open()
    const content = document.getElementById(control().getAttribute('aria-controls'))
    expect(content.textContent).toContain('Sample cue.')
    expect(useUI.getState().sheets).toHaveLength(0)
    tick(0)
    tick(0)
    expect(control().getAttribute('aria-expanded')).toBe('true')
    open()
    expect(control().getAttribute('aria-expanded')).toBe('false')
    open()
    change(a => { a.cur = 1 })
    expect(control()).toBeUndefined()
    change(a => { a.cur = 0 })
    expect(control().getAttribute('aria-expanded')).toBe('false')
    open()
    change(a => { a.entries[0].id = two.id })
    expect(control()).toBeUndefined()
  })
  it('prefers localized steps, deduplicates and resets on superset navigation with minimized media', () => {
    _setLangState('pl', { 'Exercise technique': 'Technika wykonania' }, { [one.id]: ['  Cue A. ', 'Cue A.', '  ', 'Cue B.'] }, null, true, false)
    start({ gifSize: 'mini' })
    change(a => { for (const e of a.entries) e.sg = 'g' })
    expect(control().textContent).toContain('Technika wykonania')
    open()
    expect([...container.querySelectorAll('.steps-list li')].map(x => x.textContent)).toEqual(['Cue A.', 'Cue B.'])
    tick(0)
    expect(useStore.getState().S.active.cur).toBe(1)
    expect(control().getAttribute('aria-expanded')).toBe('false')
  })
  it('uses English steps when localized content is absent', () => {
    _setLangState('pl', {}, null, null, true, false)
    _setDetails({ [two.id]: ['Fallback cue.'] }, {}, {})
    start()
    change(a => { a.cur = 1 })
    open()
    expect(container.textContent).toContain('Fallback cue.')
  })
})

describe('live Cards', () => {
  it('keeps suggested counts out of the set menu and live progression cues until revealed', () => {
    const e = entry('0652', [{ ...work(0), r: 9 }], { reps: 9, bodyweight: true })
    e.planned = { sets: 1, reps: 8 }
    e.plan = { policy: 'linear', kind: 'up', reps: 9, why: ['Bodyweight: every rep last time, so go for {0} this time.', 9] }
    mount([e], { workoutView: 'cards', hideSuggestedReps: true })
    const menu = () => {
      act(() => rows()[0].querySelector('button.n').click())
      const top = useUI.getState().sheets.at(-1)
      const subtitle = top.render(() => {}).props.subtitle
      act(() => useUI.getState().closeSheet(top.id))
      return subtitle
    }
    expect(menu()).toBeFalsy()
    expect(container.querySelector('.planline').textContent).toContain('8')
    expect(container.querySelector('.planline').textContent).not.toContain('9')
    expect(container.textContent).not.toContain('go for 9')
    act(() => rows()[0].querySelector('.r button').click())
    expect(menu()).toContain('9')
    expect(container.textContent).toContain('go for 9')
  })
  it('describes the available menu and locks it for later unfinished work', () => {
    mount([entry(BENCH, [work(10), work(10)])], { workoutView: 'cards' })
    const menu = i => rows()[i].querySelector('button.n')
    expect(menu(1).disabled).toBe(true)
    expect(document.getElementById(menu(0).getAttribute('aria-describedby')).textContent).toBe('More')
    tick(0)
    expect(menu(1).disabled).toBe(false)
    tick(0)
    expect(menu(1).disabled).toBe(true)
  })
  it('displays the exact selected pin even between hundredths', () => {
    mount([entry('0017', [work(6.125)])], { workoutView: 'cards', stackWeights: { '0017': { weights: [0, 6.125] } } })
    expect(weight(0).value).toBe('6.125')
  })
  it.each([['Save', 26], ['Skip', 29]])('waits for a valid full-body anchor and asks for approximate mass once (%s)', (action, expected) => {
    const cfg = { id: '0017', sets: 2, reps: 12, repsMin: 8, prog: 'adp', inc: 1, weight: 30 }
    const [e] = buildSessionEntries(clone(DEF), { id: 'r', ex: [cfg] })
    mount([e], { workoutView: 'cards' })
    type(reps(0), '14')
    expect(useUI.getState().sheets).toHaveLength(0)
    tick(0)
    expect(sets()[1].w).toBe(30)
    const sheet = useUI.getState().sheets.at(-1)
    expect(sheet?.locked).toBe(true)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const dialog = createRoot(host)
    act(() => dialog.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
    try {
      expect(host.textContent).toMatch(/approximate/i)
      expect(host.querySelector('input').value).toBe('')
      const click = text => act(() => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text).click())
      click('Save')
      expect(useStore.getState().S.active.massPrompt).toBe('pending')
      type(host.querySelector('input'), '-50')
      click('Save')
      expect(useStore.getState().S.active.massPrompt).toBe('pending')
      if (action === 'Save') type(host.querySelector('input'), '80')
      click(action)
      const { active, bodyweight } = useStore.getState().S
      expect(active.massPrompt).toBe('answered')
      expect(bodyweight.map(x => x.w)).toEqual(action === 'Save' ? [80] : [])
      expect(active.mass).toBe(action === 'Save' ? 80 : null)
      expect(sets()[1].w).toBe(expected)
      tick(0)
      tick(0)
      expect(useUI.getState().sheets).toHaveLength(0)
    } finally { act(() => dialog.unmount()); host.remove() }
  })
  it('keeps the last valid load, explains rejection and does not log a bad input on blur', () => {
    mount([entry('0294', [work(9), work(9)])], { workoutView: 'cards', dumbbells: { kg: { weights: [9, 13, 19], _ts: 1 } } })
    type(weight(0), '14')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 9, done: false })
    expect(useUI.getState().toastMsg).toContain('available')
    type(weight(0), '13')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 13, done: true })
    expect(sets()[1].w).toBe(13)
  })
  it('does not convert a negative added weight to a valid positive actual', () => {
    mount([entry('0841', [work(10), work(10)])], { workoutView: 'cards' })
    type(weight(0), '-15')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 10, done: false })
    expect(useUI.getState().toastMsg).toContain('available')
    type(weight(0), '0')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 0, done: true })
  })
  it('keeps the entire token local until blur including a legal prefix, zero and a decimal comma', () => {
    mount([entry('0294', [work(null), work(null)])], { workoutView: 'cards', dumbbells: { kg: { weights: [1, 10, 12.5] } } })
    const input = weight(0)
    for (const value of ['1', '12', '12,', '12,5']) {
      enter(input, value)
      expect(sets()[0].w).toBeNull()
    }
    act(() => input.blur())
    expect(sets()[0].w).toBe(12.5)
    type(input, '0')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 12.5, done: false })
  })
  it.each(['blur', 'Done'])('keeps the intended work row when %s commits its first load and adds warmups', commit => {
    const [e] = buildSessionEntries(clone(DEF), { id: 'r', ex: [{ id: '2330', sets: 2, reps: 10, weight: 0, prog: 'adp',
      warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }] })
    mount([e], { workoutView: 'cards' })
    const input = weight(0)
    const done = rows()[0].querySelector('[role=checkbox]')
    enter(input, '5')
    expect(sets()).toHaveLength(2)
    enter(input, '50')
    if (commit === 'blur') act(() => input.blur())
    act(() => done.click())
    expect(sets().map(s => s.w)).toEqual([25, 50, 50])
    expect(input).toBe(weight(1))
    expect(sets().map(s => s.done)).toEqual([false, true, false])
  })
  it('locks future work, reveals on minus, copies actual reps at a different load and relocks on Undo', () => {
    mount([entry('0294', [work(9), work(9), work(9)])], { workoutView: 'cards', hideSuggestedReps: true })
    expect(weight(1).disabled).toBe(true)
    expect(weight(1).value).toBe('9')
    expect(reps(1).disabled).toBe(true)
    expect(rows()[1].querySelector('[role=checkbox]').disabled).toBe(true)
    expect(reps(0).value).toBe('')
    tick(0)
    expect(sets()[0].done).toBe(false)
    act(() => rows()[0].querySelector('.r button').click())
    expect(reps(0).value).toBe('8')
    act(() => rows()[0].querySelector('.r button').click())
    expect(reps(0).value).toBe('7')
    type(reps(0), '11')
    tick(0)
    expect(reps(1).disabled).toBe(false)
    type(weight(1), '8')
    tick(1)
    expect(sets()[1]).toMatchObject({ done: true, w: 8, r: 11, repOrigin: 'copied' })
    type(reps(0), '9')
    tick(0)
    expect(reps(0).value).toBe('9')
    expect(reps(2).disabled).toBe(true)
    expect(sets()[1].r).toBe(11)
    tick(1)
    expect(reps(1).value).toBe('')
  })
  it('synchronizes sides before R completes, then locks both and allows L to finish independently', () => {
    const pair = () => ({ ...work(20), sides: { L: work(20), R: work(20) } })
    mount([entry(ROW, [pair(), pair()], { side: true })], { workoutView: 'cards' })
    type(weight(1), '23')
    expect(weight(0).value).toBe('23')
    tick(1)
    expect(weight(0).disabled && weight(1).disabled).toBe(true)
    expect(reps(0).disabled).toBe(false)
    expect(reps(2).disabled).toBe(true)
    expect(container.querySelectorAll('.setrow-side button.n')[1].disabled).toBe(true)
    type(reps(0), '7')
    tick(0)
    expect(reps(2).disabled).toBe(false)
    expect(sets()[0].sides.R).toMatchObject({ w: 23, r: 8, done: true })
    tick(1)
    expect(weight(1).disabled).toBe(true)
    tick(0)
    expect(weight(0).disabled || weight(1).disabled).toBe(false)
  })
})

describe('stepper over owned dumbbells', () => {
  const RACK = [3, 6, 8, 9, 11, 13, 15, 17, 18, 19, 21, 24]
  const weightOf = () => container.querySelector('.stp input').value
  const tap = label => act(() => container.querySelector('.stp [aria-label*=": ' + label + '"]').click())

  it('walks the bells you own', () => {
    mount([entry('0294', [work(9)], { inc: 2 })], { dumbbells: { kg: { weights: RACK, _ts: 1 } } })
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(13)
    tap('Decrease')
    tap('Decrease')
    tap('Decrease')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(8)
    expect(weightOf()).toBe('8')
  })

  it('keeps the increment without a list', () => {
    mount([entry('0294', [work(9)], { inc: 2 })], {})
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(13)
    tap('Decrease')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    // From an even weight the grid takes over again: 10 + 2 = 12, which no rack above holds.
    act(() => useStore.setState(st => { const S = clone(st.S); S.active.entries[0].sets[0].w = 10; return { S } }))
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(12)
  })
})
