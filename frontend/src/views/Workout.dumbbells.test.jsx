// @vitest-environment happy-dom
// Dumbbells on the workout screen: the weight column says what the number means when the exercise
// said (issue #474), and stays "Weight" for one-arm work and for everything as entered. With the
// dumbbells you own listed (#376), + and − walk from bell to bell.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import Toast from '../components/Toast.jsx'
import Modals from '../components/Modals.jsx'
import RestTimer from '../components/RestTimer.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { finishWorkoutNow } from '../sheets.jsx'
import { overlayTakesBack } from '../lib/back.js'
import { buildCompletedWorkout, savedIntervals } from '../lib/finish-workout.ts'
import { outboundState, stateJson } from '../lib/state-json.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { restNextLine } from '../lib/rest-next.js'
import { restStartText } from '../lib/spoken-cues.js'
import { defaultConfig } from '../lib/history.ts'
import { goLighter } from '../lib/daily-form.js'
import { finishCompare } from '../lib/finish-compare.js'
import { todayISO } from '../lib/format.ts'
import { _setLangState, _setDetails } from '../lib/i18n-core.ts'
import pl from '../locales/pl.js'
import { EXIDX, registerCustom } from '../lib/exercises.ts'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn(), queueTones: () => () => {} }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

const BENCH = '0289'   // dumbbell bench press
const ROW = '0292'     // dumbbell one arm bent-over row

const work = w => ({ w, r: 8, done: false })
const entry = (id, sets, target = {}) => ({ id, target: { sets: sets.length, reps: 8, mode: 'reps', ...target }, sets })

let root, container
beforeEach(() => { useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null }) })
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  if (container) container.remove()
  root = container = null
})

function mount(entries, patch = {}, routineId = null, modals = false) {
  const S = clone(DEF)
  S.unit = 'kg'
  S.workoutView = 'list'
  Object.assign(S, patch)
  const start = Date.now()
  S.active = { id: 'db-test', d: '2026-10-09', start, exposureStart: start, routineId, name: 'Dumbbells', bw: null, cur: 0, entries, workoutView: S.workoutView }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /><RestTimer />{modals && <Modals />}</MemoryRouter>))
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
  beforeEach(() => vi.stubGlobal('Capacitor', { getPlatform: () => 'android' }))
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
    vi.unstubAllGlobals()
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
    expect(content.getAttribute('aria-labelledby')).toBe(control().id)
    expect(content.getAttribute('role')).toBe('region')
    expect(content.textContent).toContain('Sample cue.')
    expect(useUI.getState().sheets).toHaveLength(0)
    type(reps(0), '11')
    tick(0)
    act(() => useUI.getState().addRest(15))
    expect(sets()[0]).toMatchObject({ r: 11, done: true })
    expect(control().getAttribute('aria-expanded')).toBe('true')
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
    change(a => { a.id = 'new-session' })
    expect(control().getAttribute('aria-expanded')).toBe('false')
    open()
    change(a => { a.entries[0].id = two.id })
    expect(control()).toBeUndefined()
  })
  it('keeps one cue between media and notes, with the original details route and a collapsed replacement', () => {
    _setDetails({ [BENCH]: ['First cue.'], [ROW]: ['Second cue.'] }, {}, null)
    const routine = { id: 'r', ex: [{ id: BENCH, sets: 2, reps: 8, note: 'Plan cue.' }] }
    const entries = buildSessionEntries(DEF, routine)
    entries[0].note = 'Today only.'
    mount(entries, { workoutView: 'cards', gifSize: 'full', routines: [routine] }, routine.id)
    expect(control().parentElement.previousElementSibling.classList.contains('exmedia')).toBe(true)
    expect(control().parentElement.nextElementSibling.classList.contains('exhd')).toBe(true)
    open()
    act(() => container.querySelector('.giftoggle').click())
    expect(container.querySelector('.wthumb')).toBeTruthy()
    expect(control().getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent.match(/First cue\./g)).toHaveLength(1)
    expect([...container.querySelectorAll('.exnote')].map(el => el.textContent)).toEqual(['Plan cue.', 'Today only.'])
    const top = () => useUI.getState().sheets.at(-1)
    const menu = () => {
      act(() => container.querySelector('.exhd [title=More]').click())
      const { sections } = top().render(() => {}).props
      act(() => useUI.getState().closeSheet(top().id))
      return sections
    }
    const detail = menu()[1].more[0].items.find(x => x?.label === 'How to do it')
    act(() => detail.onClick())
    expect(top().render(() => {}).props.ex.id).toBe(BENCH)
    act(() => useUI.getState().closeSheet(top().id))
    const swap = menu()[0].items.find(x => x?.label === 'Swap exercise')
    act(() => swap.onClick())
    act(() => top().render(() => {}).props.onPick(EXIDX[ROW], true))
    expect(useStore.getState().S.active.entries[0].id).toBe(ROW)
    expect(control().getAttribute('aria-expanded')).toBe('false')
    open()
    expect(container.textContent).toContain('Second cue.')
    expect(container.textContent).not.toContain('First cue.')
  })
  it('prefers localized steps, deduplicates and resets on superset navigation with minimized media', () => {
    _setLangState('pl', { 'Exercise technique': 'Technika wykonania' }, { [one.id]: ['  Cue A. ', 'Cue A.', 'cue   a!', '...', '  ', 'Cue B.'] }, null, true, false)
    start({ gifSize: 'mini' })
    change(a => { for (const e of a.entries) e.sg = 'g' })
    expect(control().textContent).toContain('Technika wykonania')
    open()
    expect([...container.querySelectorAll('.steps-list li')].map(x => x.textContent)).toEqual(['Cue A.', 'Cue B.'])
    tick(0)
    expect(useStore.getState().S.active.cur).toBe(1)
    expect(control().getAttribute('aria-expanded')).toBe('false')
  })
  it.each(['web', 'ios'])('leaves the native detail sheet as the technique route on %s', platform => {
    vi.stubGlobal('Capacitor', { getPlatform: () => platform })
    start()
    expect(control()).toBeUndefined()
  })

  it('uses a meaningful local description before English and names both controls in a superset', () => {
    _setLangState('pl', {}, { [two.id]: [' ... '] }, null, true, false)
    _setDetails({ [two.id]: ['Fallback.'] }, {}, { [two.id]: 'Local cue.' })
    start()
    change(a => { for (const e of a.entries) e.sg = 'g' })
    const controls = [...container.querySelectorAll('button')].filter(b => b.textContent.includes('Exercise technique'))
    expect(controls.map(c => c.getAttribute('aria-label'))).toEqual(['Exercise technique, A', 'Exercise technique, B'])
    expect(new Set(controls.map(c => c.getAttribute('aria-controls'))).size).toBe(2)
    act(() => controls[1].click())
    expect(container.textContent).toContain('Local cue.')
    expect(container.textContent).not.toContain('Fallback.')
  })

  it('distinguishes identical localized superset names and marks only English fallback cues', () => {
    const ids = ['0594', '9509']
    _setLangState('pl', pl, { '0594': ['Wskazówka.'] }, { '0594': 'łydki', '9509': 'łydki' }, false)
    _setDetails({ '9509': ['Fallback.'] }, {}, {})
    mount(ids.map(id => ({ ...entry(id, [work(10)]), sg: 'g' })), { workoutView: 'cards', gifSize: 'off' })
    const controls = [...container.querySelectorAll('button')].filter(b => b.textContent.includes('Technika wykonania'))
    expect(controls.map(c => c.getAttribute('aria-label'))).toEqual(['Technika wykonania, 1. Łydki', 'Technika wykonania, 2. Łydki'])
    for (const c of controls) act(() => c.click())
    const regions = controls.map(c => document.getElementById(c.getAttribute('aria-controls')))
    expect(regions.map(r => r.textContent)).toEqual(['Wskazówka.', 'Fallback.'])
    expect(regions.map(r => r.getAttribute('lang'))).toEqual([null, 'en'])
  })

  it.each([{ steps: [] }, { steps: ['...', ' '] }])('falls back when translated steps contain no words (%j)', ({ steps }) => {
    _setLangState('pl', {}, { [two.id]: steps }, null, true, false)
    _setDetails({ [two.id]: ['Useful fallback.'] }, {}, { [two.id]: '...' })
    start()
    change(a => { a.cur = 1 })
    open()
    expect(container.querySelector('.steps-list li').textContent).toBe('Useful fallback.')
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

describe('Why this weight on live Android Cards', () => {
  beforeEach(() => vi.stubGlobal('Capacitor', { getPlatform: () => 'android' }))
  afterEach(() => {
    vi.unstubAllGlobals()
    _setLangState('en', {}, null, null, true, false)
  })
  const single = { id: '2330', sets: 3, repsMin: 8, reps: 12, weight: 15, prog: 'adp', inc: 2.5 }
  const timed = { id: '0463', sets: 2, sec: 30, mode: 'time', prog: 'time', side: true, weight: 12.25 }
  const start = (ex = [single], patch = {}) => {
    const routine = { id: 'press', ex }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', gifSize: 'off', restSec: 60,
      stackWeights: { '2330': { weights: [5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25, 27.5] } }, ...patch }
    mount(buildSessionEntries(S, routine), S, routine.id, true)
  }
  const controls = () => [...container.querySelectorAll('.setrow button.n, .setrow-side > button.n')]
  const popup = () => document.querySelector('[role=dialog].load-popup')
  const actions = i => {
    act(() => controls()[i].click())
    const menu = container.querySelector('#modal-root .sheet')
    expect(menu).toBeTruthy()
    expect(popup()).toBeNull()
    return [...menu.querySelectorAll('.menu-item .tt')].map(n => n.textContent)
  }
  const choose = (i = 0) => act(() => container.querySelectorAll('.menu-item')[i].click())
  const open = (i, label = 'Why this weight?') => {
    const labels = actions(i)
    expect(labels[0]).toBe(label)
    expect(labels.filter(s => s === label)).toHaveLength(1)
    expect(container.querySelector('.menu-item').querySelector('.ss')).toBeNull()
    choose()
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(container.querySelector('.menu-item')).toBeNull()
    expect(popup()).toBeTruthy()
  }
  const back = () => act(() => { expect(overlayTakesBack()).toBe(true) })
  const key = (el, key) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true })) })
  const change = fn => act(() => useStore.getState().update(fn))

  it.each([[15, 'up', 'Harder'], [6, 'down', 'Easier'], [10, 'same', 'Hold']])(
    'shows the signed training direction after %i reps without exposing the range', (n, trend, label) => {
      start([single], { hideSuggestedReps: true })
      type(reps(0), String(n))
      tick(0)
      open(1)
      expect(popup().querySelectorAll('.load-group h4')).toHaveLength(2)
      expect(popup().querySelector('.load-trend.' + trend)?.textContent).toBe(label)
      expect(popup().querySelector('.load-result')?.textContent).toContain(sets()[1].w + ' kg')
      expect(popup().textContent).not.toContain('8–12')
      if (n !== 10) expect(popup().querySelector('.load-change.' + trend)?.textContent).toMatch(/%.* kg × .* = .* kg/)
      else expect(popup().querySelector('.load-change')).toBeNull()
    })
  it.each([['0463', false], ['0715', true]])('opens a timed loading decision once per set on Android Cards (%s)', (id, side) => {
    const cfg = { id, mode: 'time', sets: 2, sec: 30, secMax: 60, inc: 5, prog: 'time-load', timeLoadWeights: [0, 1, 1.25], side }
    start([cfg], { hideSuggestedReps: true })
    open(0)
    expect(popup().textContent).toMatch(/baseline/)
    expect(popup().textContent).toContain('0 kg')
    back()
    if (side) {
      expect(actions(1)).not.toContain('Why this weight?')
      act(() => useUI.getState().closeAll())
    }
    open(side ? 2 : 1)
    expect(popup().textContent).not.toMatch(/\d+ reps/)
  })
  it('keeps the earned plank load, manual edit and inherited pair distinct on reopen', () => {
    const cfg = { id: '0715', mode: 'time', sets: 2, sec: 30, secMax: 60, inc: 5, prog: 'time-load', timeLoadWeights: [0, 1, 1.25, 2], side: true }
    const last = { id: 'last', d: '2026-09-01', entries: [{
      id: cfg.id, rid: 'press', planned: { ...cfg, policy: cfg.prog }, target: { ...cfg, sec: 60, weight: 1 },
      sets: ['L', 'R', 'L', 'R'].map(side => ({ side, w: 1, sec: 60, done: true })),
    }] }
    start([cfg], { hideSuggestedReps: true, workouts: [last] })
    open(0)
    expect(popup().textContent).toMatch(/1 kg.*60s.*Heavier load.*30s.*1\.25 kg/)
    back()
    type(rows()[0].querySelector('.r input'), '2')
    expect(sets().map(s => s.w)).toEqual([2, 2, 2, 2])
    // A normal local-store round trip must not recompute from today's plan or history.
    change(s => { s.workouts = []; s.active = clone(s.active) })
    open(0)
    expect(popup().textContent).toMatch(/2 kg.*manually.*original suggestion was 1\.25 kg/)
    back()
    open(2)
    expect(popup().textContent).toMatch(/Copied the manual entry from set 1.*2 kg/)
    expect(popup().textContent).not.toMatch(/1\.25 kg|%|reps/i)
    back()
    // Older app versions carried a generic Last reason which could disagree with the timed prescription.
    change(s => { s.active.entries[0].sets[0].loadReason = { kind: 'last', w: 1, selected: 1 } })
    expect(actions(0)).not.toContain('Why this weight?')
  })
  it.each(['time', 'invalid'])('does not offer timed weight explanations for %s', kind => {
    const cfg = kind === 'time' ? timed : { ...timed, prog: 'time-load', timeLoadWeights: [] }
    start([cfg])
    expect(actions(0)).not.toContain('Why this weight?')
  })

  it('keeps a historical +4% formula neutral and the actual lower resistance red when body mass changed', () => {
    const why = { kind: 'adp', source: { set: 1, w: 30, r: 13, d: '2026-11-15' }, min: 8, max: 12,
      change: .04, mass: 80, sessionMass: 70, rawEntered: 28, target: 28, choice: 'direction', selected: 25 }
    const ex = entry('0017', [{ w: 25, loadReason: why }])
    mount([{ ...ex, loadBasis: 'assistance' }], { workoutView: 'cards', hideSuggestedReps: true }, null, true)
    open(0)
    expect(popup().textContent).toMatch(/80 kg − 30 kg = 50 kg.*\+4%.*70 kg − 25 kg = 45 kg/)
    expect(popup().querySelector('.load-trend.down')?.textContent).toBe('Easier')
    expect(popup().querySelector('.load-change')).toBeNull()
    expect(popup().textContent).not.toMatch(/makes this set harder|8–12/)
  })
  it('marks reduced assistance as harder without tagging a warm-up or manual decision as progress', () => {
    const why = { kind: 'adp', source: { set: 1, w: 30, r: 13 }, min: 8, max: 12, change: .04,
      mass: 80, rawEntered: 28, target: 28, choice: 'direction', selected: 25 }
    const ex = entry('0017', [{ w: 25, loadReason: why }, { w: 20, weightOrigin: 'manual', loadReason: why },
      { w: 40, warmup: true, loadReason: { kind: 'ramp', w: 25, pct: 50, inverse: true, target: 37.5, selected: 40 } }])
    mount([{ ...ex, loadBasis: 'assistance' }], { workoutView: 'cards', hideSuggestedReps: true }, null, true)
    open(0)
    expect(popup().querySelector('.load-trend.up')?.textContent).toBe('Harder')
    expect(popup().textContent).toContain('5 kg less assistance')
    back()
    for (const i of [1, 2]) { open(i); expect(popup().querySelector('.load-trend')).toBeNull(); back() }
  })

  it('puts only the question above the existing actions and leaves the set fields unchanged', () => {
    start()
    expect(container.querySelector('.load-info, .load-card')).toBeNull()
    expect(actions(0)).toEqual(['Why this weight?', 'Taken to failure', 'Drop set', 'Rest-pause burst', 'Film this set', 'Note', 'More'])
    choose(1)
    expect(sets()[0].failure).toBe(true)
    expect(popup()).toBeNull()
    expect(actions(1)).toEqual(['Why this weight?'])
    choose()
    expect(popup().textContent).toMatch(/Set 2.*Why this weight\?.*15 kg/)
    back()
    expect(weight(1).disabled).toBe(true)
    expect(rows()[1].querySelector('[role=checkbox]').disabled).toBe(true)
    expect(sets()[1].done).toBe(false)
  })

  it('opens the Polish question first and keeps the hidden target out of the menu and dialog', () => {
    _setLangState('pl', pl)
    start([single], { lang: 'pl', hideSuggestedReps: true })
    const question = 'Dlaczego ten ciężar?'
    expect(actions(0)[0]).toBe(question)
    const menu = container.querySelector('#modal-root .sheet')
    expect(menu.textContent).not.toMatch(/8–12|Plan przewiduje/)
    choose()
    expect(menu.isConnected).toBe(false)
    expect(popup().textContent).toContain(question)
    expect(popup().textContent).toContain('Plan przewiduje 15 kg')
    expect(popup().outerHTML).not.toContain('8–12')
    expect(document.activeElement.getAttribute('aria-label')).toBe(pl.Close)
    key(document.activeElement, 'Escape')
    expect(document.activeElement).toBe(controls()[0])
  })

  it('keeps a focused weight draft and its ramp through the menu, outside tap, Back, Escape and Close', () => {
    start([{ ...single, warmup: 'own', warmupRows: [50, 75].map(wp => ({ wp, r: 5 })) }])
    expect(controls()).toHaveLength(5)
    expect(controls()[1].getAttribute('aria-label')).toContain('Warm-up 2')
    const snapshot = useStore.getState().S
    const field = weight(2)
    enter(field, '17.5')
    for (const dismiss of [() => act(() => document.querySelector('.load-backdrop .mback').click()), back,
      () => key(document.activeElement, 'Escape'), () => act(() => popup().querySelector('button').click())]) {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      act(() => { controls()[1].dispatchEvent(down) })
      expect(down.defaultPrevented).toBe(true)
      open(1)
      expect(popup().textContent).toMatch(/Warm-up 2.*75%.*15 kg.*11\.25 kg.*10 kg/)
      expect(popup().getAttribute('aria-modal')).toBe('true')
      expect(document.getElementById(popup().getAttribute('aria-describedby')).textContent).toContain('11.25 kg')
      expect(document.activeElement).toBe(popup().querySelector('button'))
      dismiss()
      expect(popup()).toBeNull()
      expect(overlayTakesBack()).toBe(false)
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('17.5')
      expect(useStore.getState().S).toBe(snapshot)
    }
    act(() => field.blur())
    expect(sets().find(r => !r.warmup).w).toBe(17.5)
  })

  it.each([[55, true, 55], [53, true, 50], [55, false, 55]])(
    'validates the partner’s %i kg draft when a hold advances Cards (Why %s)', (draft, why, expected) => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(new Date('2026-10-09T12:00:00Z'))
        const pair = { sg: 'pair', sets: 2, sgGap: 5, sgRest: 60 }
        const ex = [{ ...timed, ...pair, sec: 7, side: false, weight: 0 }, { ...single, ...pair, weight: 0 }]
        const entries = buildSessionEntries(DEF, { id: 'press', ex })
        entries[1].sets[0] = { w: 50, r: 10, done: true }
        const d = '2026-10-08', at = Date.parse(d)
        const history = buildCompletedWorkout({ id: 'last', d, start: at, exposureStart: at, routineId: 'press', entries }, { end: at + 60000 })
        const weights = Array.from({ length: 39 }, (_, i) => 5 + i * 2.5)
        start(ex, {
          autoHolds: false, timedSetOvertime: false, workouts: [history], stackWeights: { '2330': { weights } },
        })
        const ui = useUI.getState
        const active = () => useStore.getState().S.active
        expect(weight(2).value).toBe('50')
        type(reps(2), '10')
        act(() => rows()[0].querySelector('.setgo').click())
        const { endsAt } = ui().work
        enter(weight(2), String(draft))
        if (why) open(2)
        act(() => { vi.advanceTimersByTime(6999) })
        expect(ui()).toMatchObject({ work: { endsAt }, timer: null, countIn: null })
        expect(active().entries[1].sets[0]).toMatchObject({ w: 50, done: false })
        expect(weight(2).value).toBe(String(draft))
        if (why) expect(popup().textContent).toContain('50 kg')
        act(() => { vi.advanceTimersByTime(1) })
        expect(popup()).toBeNull()
        expect(active().cur).toBe(1)
        expect(ui()).toMatchObject({ work: null, countIn: null, timer: { total: 5, endsAt: endsAt + 5000 } })
        expect(weight(2).value).toBe(String(expected))
        if (draft !== expected) expect(ui().toastMsg).toBe('Enter an available weight.')
        const done = rows()[2].querySelector('[role=checkbox]')
        act(() => done.dispatchEvent(new Event('pointerdown', { bubbles: true })))
        tick(2)
        expect(weight(2).value).toBe(String(expected))
        expect(active().entries[1].sets[0]).toMatchObject({ done: true, w: expected, r: 10 })
        expect(ui()).toMatchObject({ work: null, countIn: null, timer: { total: 60 } })
        act(() => finishWorkoutNow())
        const saved = useStore.getState().S.workouts.find(w => w.id === 'db-test')
        expect(saved.entries.map(e => e.sets.filter(s => s.done))).toMatchObject([[{ sec: 7 }], [{ w: expected, r: 10 }]])
      } finally {
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    })

  it.each([[34, 15], [1, 14.5]])('keeps the count-in waiting through a %i s explanation until the timed weight commits', (seconds, w) => {
    vi.useFakeTimers()
    try {
      const group = { sg: 'pair', sgRest: 60, sgGap: 5, sets: 2 }
      start([{ ...single, ...group }, { ...timed, ...group, side: false }], { autoHolds: true, timedSetOvertime: false })
      const wait = ms => act(() => { vi.advanceTimersByTime(ms) })
      const ui = useUI.getState
      type(reps(0), '7')
      tick(0)
      const field = reps(2) // The timed row has weight in its second column.
      enter(field, '15')
      wait(5000)
      const pending = ui().countIn
      expect(pending).toMatchObject({ waiting: true, paused: true, left: 3, owner: { id: '0463', i: 0 } })
      open(0)
      wait(seconds * 1000)
      expect(ui().countIn).toBe(pending)
      back()
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('15')
      if (w !== 15) enter(field, String(w))
      wait(4000)
      expect(ui().countIn).toBe(pending)
      expect(ui().work).toBeNull()
      expect(useStore.getState().S.active.entries[1].sets[0]).toMatchObject({ w: 12.25, done: false })
      act(() => field.blur())
      wait(3000)
      expect(ui().work).toMatchObject({ total: 30, owner: { id: '0463', i: 0 } })
      wait(30000)
      expect(ui().timer.total).toBe(90)
      const { S } = useStore.getState()
      for (const workout of [buildCompletedWorkout(S.active), outboundState(S).active]) {
        expect(workout.entries[1].sets.filter(s => s.done)).toMatchObject([{ sec: 30, w, plannedRest: 60 }])
      }
    } finally {
      act(() => useUI.getState().stopCountIn())
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('opens one explanation per pair including a partial and future set, preserving timed actions in the superset', () => {
    const group = { sg: 'pair', sgRest: 60, sgGap: 5 }
    start([{ ...single, ...group, side: true, repsMin: 16, reps: 24 }, { ...timed, ...group }])
    expect(controls()).toHaveLength(7)
    for (const i of [0, 1, 2]) {
      const button = controls()[i]
      expect(button.getAttribute('aria-label')).toContain('Set ' + (i + 1))
      open(i)
      expect(popup().textContent).toContain('15 kg')
      back()
      expect(document.activeElement).toBe(button)
    }
    for (const i of [3, 4]) {
      expect(actions(i)).toEqual(['Taken to failure', 'How hard it felt', 'Film this set', 'Note', 'More'])
      act(() => useUI.getState().closeAll())
    }
    expect(controls()[5].disabled).toBe(true)
    tick(1)
    open(0)
    expect(popup().textContent).toContain('15 kg')
    expect(sets()[0].sides.R.done).toBe(true)
    expect(sets()[0].sides.L.done).toBe(false)
  })

  it('blocks workout keys and invalidates stale callbacks, owner changes and required workflows', () => {
    start([single, { ...single, id: '0189' }])
    open(0)
    key(document.activeElement, 'ArrowRight')
    expect(useStore.getState().S.active.cur).toBe(0)
    act(() => { useUI.getState().openSheet(() => <h3>Reminder</h3>, { locked: true }) })
    expect(popup()).toBeNull()
    expect(overlayTakesBack()).toBe(false)
    act(() => useUI.getState().closeAll())
    expect(popup()).toBeNull()
    open(1)
    change(s => { s.active.massPrompt = 'pending' })
    expect(popup()).toBeNull()
    change(s => { delete s.active.massPrompt })
    open(1)
    change(s => { s.active.cur = 1 })
    expect(popup()).toBeNull()
    open(0)
    change(s => { s.active.id = 'other-workout' })
    expect(popup()).toBeNull()
    actions(0)
    const stale = useUI.getState().sheets.at(-1).render(() => {}).props.sections[0].items[0]
    act(() => useUI.getState().closeAll())
    change(s => { s.active.entries[1].id = '0017' })
    act(() => stale.onClick())
    expect(popup()).toBeNull()
    open(1)
    act(() => useStore.setState({ user: { id: 'other-owner' } }))
    expect(popup()).toBeNull()
    expect(overlayTakesBack()).toBe(false)
    act(() => useStore.setState({ user: null }))
    expect(popup()).toBeNull()
  })

  it.each([false, true])('preserves the original manual decision and the live rest, Hide %s', hideSuggestedReps => {
    start([single], { hideSuggestedReps })
    type(weight(0), '25')
    type(reps(0), '6')
    tick(0)
    const first = clone(sets()[0])
    const timer = useUI.getState().timer
    open(0)
    expect(popup().textContent).toMatch(/25 kg.*manually.*15 kg.*plan/)
    expect(useUI.getState().timer).toBe(timer)
    back()
    act(() => useUI.getState().pauseRest())
    const paused = useUI.getState().timer
    expect(paused.paused).toBeTruthy()
    const check = () => {
      open(1)
      expect(popup().textContent).toMatch(/Set 1.*25 kg.*6 reps.*below range.*22\.5 kg/)
      expect(popup().textContent).toMatch(/-8%.*23 kg.*22\.5 kg/)
      if (hideSuggestedReps) expect(popup().outerHTML).not.toMatch(/8–12|8 reps|12 reps|loadReason|data-(?!icon)/i)
      else expect(popup().textContent).toContain('8–12')
      back()
    }
    check()
    expect(useUI.getState().timer).toBe(paused)
    expect(sets()[0]).toEqual(first)
    type(weight(1), '20')
    type(reps(1), '13')
    tick(1)
    check()
    const frozen = clone(sets()[1].loadReason)
    type(reps(0), '14')
    expect(sets()[1].loadReason).toEqual(frozen)
    check()
    tick(1)
    expect(sets()[1].loadReason).toEqual(frozen)
  })

  const carry = { id: '2917', ...defaultConfig('2917') }
  const dumbbells = { kg: { weights: [1, 2, 2.5, 3, 4, 5, 6, 7, 7.5, 8, 9, 10, 12.5, 15, 17.5, 20, 22.5, 25, 27.5, 30, 32.5, 35, 37.5, 40] } }
  it.each(['en', 'pl'])('explains the carry minimum before and after a manual load and reopen in %s', lang => {
    const polish = lang === 'pl'
    if (polish) _setLangState('pl', pl)
    start([carry], { dumbbells, lang, hideSuggestedReps: true })
    const inspect = () => {
      const timer = useUI.getState().timer
      open(0, polish ? 'Dlaczego ten ciężar?' : 'Why this weight?')
      const text = document.getElementById(popup().getAttribute('aria-describedby')).textContent
      expect(text).toContain(polish ? 'Nie zaplanowano dodatkowego ciężaru.' : 'No extra weight was prescribed.')
      expect(text).toContain(polish ? '1 kg na hantel to najmniejsza dostępna wartość.' : '1 kg per dumbbell is the minimum available.')
      back()
      expect(useUI.getState().timer).toBe(timer)
      return text
    }
    expect(sets()[0]).toMatchObject({ w: 1, m: 20, loadReason: { kind: 'optional', target: 0, selected: 1, choice: 'minimum' } })
    inspect()
    type(reps(0), polish ? '7,5' : '7.5')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 7.5, m: 20, done: true })
    const saved = clone(useStore.getState().S)
    act(() => root.render(null))
    useStore.setState({ S: saved })
    act(() => root.render(<MemoryRouter><Workout /><RestTimer /><Modals /></MemoryRouter>))
    expect(inspect()).toMatch(polish ? /7,5 kg na hantel wpisano ręcznie.*Pierwotna propozycja to 1 kg/ : /7\.5 kg per dumbbell manually.*original suggestion was 1 kg/)
    const finished = buildCompletedWorkout(saved.active).entries[0].sets[0]
    expect(finished).toMatchObject({ w: 7.5, m: 20, done: true })
    expect(finished).not.toHaveProperty('loadReason')
  })

  it.each([[0, 0], [11, 10]])('keeps a carry at %i kg distinct from the automatic minimum', (weight, w) => {
    start([{ ...carry, weight }], weight ? { dumbbells } : {})
    expect(sets()[0].w).toBe(w)
    open(0)
    expect(popup().textContent).toContain(weight ? '10 kg per dumbbell is the next available value below the target.' : 'No extra weight was prescribed.')
    expect(popup().textContent).not.toContain('minimum')
    back()
    if (!weight) {
      type(reps(0), '7.5')
      open(0)
      expect(popup().textContent).toContain('7.5 kg per dumbbell manually')
      expect(popup().textContent).not.toMatch(/original suggestion|0 kg/)
    }
  })

  it.each([[100, 14, 'maximum'], [5, 7, 'minimum']])(
    'keeps the %i kg limit visible after %i reps with and without Hide', (w, r, limit) => {
      const weights = Array.from({ length: 39 }, (_, i) => 5 + 2.5 * i)
      start([{ ...single, weight: w }], { stackWeights: { '2330': { weights } }, hideSuggestedReps: true })
      type(reps(0), String(r))
      tick(0)
      const timer = useUI.getState().timer
      expect(timer.total).toBe(r < 8 ? 90 : 60)
      for (const hide of [true, false]) {
        if (!hide) change(s => { s.hideSuggestedReps = false })
        open(1)
        expect(popup().textContent).toContain(w + ' kg total is the ' + limit + ' available.')
        expect(popup().querySelector('.load-change')).toBeNull() // capped to the same pin
        if (hide) expect(popup().outerHTML).not.toMatch(/8–12|8 reps|12 reps|loadReason/i)
        else expect(popup().textContent).toContain('8–12')
        back()
        expect(sets()[1].w).toBe(w)
        expect(useUI.getState().timer).toBe(timer)
      }
    })

  it.each([false, true])('checks the Go Lighter bar minimum against the fixed bars (20 kg listed %s)', listed => {
    const weights = listed ? [10, 15, 20, 25, 30] : [10, 15, 25, 30]
    start([{ ...single, id: '0025', weight: 25 }], { stackWeights: { '0025': { weights } }, hideSuggestedReps: true })
    change(s => { goLighter(s, 'load') })
    const before = useStore.getState().S
    expect(before.active.lighter).toBe('load')
    expect(sets()[0].w).toBe(20)
    open(0)
    const text = popup().textContent
    expect(text).toMatch(/Lighter workout.*25 kg.*-10%.*22\.5 kg.*20 kg/)
    if (listed) expect(text).toContain('next available value below')
    else {
      expect(text).toMatch(/bar minimum.*20 kg.*missing from your weight list/)
      expect(text).not.toMatch(/available|8–12/)
    }
    expect(useStore.getState().S).toBe(before)
  })

  it.each([5, 6])('distinguishes a bodyweight set increase from the ceiling after %i successful sets', count => {
    const cfg = { id: '0662', bodyweight: true, sets: count, reps: 10, repsMax: 12, prog: 'linear' }
    const previous = { id: cfg.id, target: { ...cfg, reps: 12 }, sets: Array.from({ length: count }, () => ({ w: 0, r: 12, done: true })) }
    start([cfg], { workouts: [{ id: 'p', d: '2026-09-21', routineId: 'press', entries: [previous] }], hideSuggestedReps: true })
    const atLimit = count === 6
    const entry = useStore.getState().S.active.entries[0]
    expect(entry.plan.kind).toBe(atLimit ? 'hold' : 'up')
    expect(!!entry.plan.harderVariation).toBe(atLimit)
    expect(entry.target).toMatchObject({ sets: 6, reps: atLimit ? 12 : 10, weight: 0 })
    for (const hide of [true, false]) {
      if (!hide) change(s => { s.hideSuggestedReps = false })
      open(0)
      expect(popup().textContent).toContain(atLimit ? 'set limit. Add weight or try a harder variation.' : 'Add a set at the same weight.')
      if (hide) expect(popup().outerHTML).not.toMatch(/10 reps|12 reps|6 sets|Target|loadReason/i)
      back()
    }
  })

  it.each([['0662', '0283'], ['0725', undefined]])('explains whether skill ladder %s has a next exercise', (id, next) => {
    const cfg = { id, bodyweight: true, sets: 2, reps: 12, prog: 'ladder' }
    const previous = { id, target: cfg, sets: [0, 1].map(() => ({ w: 0, r: 12, done: true })) }
    const workouts = [{ id: 'p', d: '2026-09-21', routineId: 'press', entries: [previous] }]
    start([cfg], { workouts, hideSuggestedReps: true })
    const plan = useStore.getState().S.active.entries[0].plan
    expect(plan.kind).toBe(next ? 'ladder' : 'hold')
    expect(plan.next).toBe(next)
    for (const hide of [true, false]) {
      if (!hide) change(s => { s.hideSuggestedReps = false })
      open(0)
      expect(popup().textContent).toContain(next ? 'ready for the next rung' : 'No higher rung is available.')
      if (hide) expect(popup().outerHTML).not.toMatch(/12 reps|Target|loadReason/i)
      back()
      expect(sets()[0]).toMatchObject({ w: 0, done: false })
    }
  })

  it('shows the absence of a suggestion, then the accepted manual value without a phantom recommendation', () => {
    start([{ ...single, weight: 0 }])
    open(0)
    expect(popup().textContent).toContain('No earlier usable result')
    back()
    type(weight(0), '12.25')
    expect(sets()[0].w).toBeNull()
    type(weight(0), '15')
    open(0)
    expect(popup().textContent).toContain('You entered 15 kg')
    expect(popup().textContent).not.toMatch(/earlier|original suggestion/)
    back()
    open(1)
    expect(popup().textContent).toContain('Copied the manual entry from set 1.')
  })

  it.each(['web', 'ios'])('leaves %s Cards untouched', platform => {
    vi.stubGlobal('Capacitor', { getPlatform: () => platform })
    start()
    expect(actions(0)).not.toContain('Why this weight?')
  })
  it('does not add a disclosure to standalone List', () => {
    start([single], { workoutView: 'list' })
    expect(actions(0)).not.toContain('Why this weight?')
  })
})

describe('plateau targets on live Android Cards', () => {
  beforeEach(() => vi.stubGlobal('Capacitor', { getPlatform: () => 'android' }))
  afterEach(() => vi.unstubAllGlobals())
  const press = { id: '2330', sets: 3, repsMin: 8, reps: 15, prog: 'adp', inc: 2.5 }
  const start = (history = [[15, 13, 11], [14, 14, 10]], config = {}, patch = {}) => {
    const routine = { id: 'r', ex: [{ ...press, ...config }] }
    const S = { ...clone(DEF), unit: 'kg', workoutView: 'cards', hideSuggestedReps: true, routines: [routine],
      stackWeights: { '2330': { weights: [45, 50] } }, ...patch }
    S.workouts = history.map((counts, i) => {
      const entries = buildSessionEntries(S, routine)
      entries[0].sets = counts.map(r => typeof r === 'number' ? { w: 50, r, done: true } : r)
      const start = Date.now() - (history.length - i) * 86400000
      const d = new Date(start).toISOString().slice(0, 10)
      return buildCompletedWorkout({ id: String(i), d, start, exposureStart: start, routineId: routine.id, entries }, { end: start + 60000 })
    })
    const entries = buildSessionEntries(S, routine)
    const before = clone(entries)
    mount(entries, S, routine.id, true)
    return before
  }
  const values = () => rows().map((_, i) => reps(i).value)
  const choose = text => act(() => [...container.querySelectorAll('button')].find(b => b.textContent === text).click())
  const resume = () => {
    const saved = stateJson(useStore.getState().S)
    act(() => root.render(null))
    useStore.setState({ S: JSON.parse(saved) })
    act(() => root.render(<MemoryRouter><Workout /><RestTimer /><Modals /></MemoryRouter>))
    expect(stateJson(useStore.getState().S)).toBe(saved)
  }

  // A keyboard, paste or IME can replace the selection with exactly the text already displayed.
  // Dispatch the post-edit input without manufacturing a different value for React's change tracker.
  const replaceWithSame = (input, inputType) => act(() => {
    input.focus()
    input.select()
    const event = { bubbles: true, data: input.value, inputType }
    input.dispatchEvent(new InputEvent('beforeinput', event))
    input.dispatchEvent(new InputEvent('input', event))
    input.blur()
  })

  it('logs the explicitly retyped plateau target after a load change instead of copying the previous actual', () => {
    start([[10, 8], [9, 7]], { sets: 2, reps: 12 }, { stackWeights: {} })
    type(reps(0), '10')
    tick(0)
    expect(values()).toEqual(['10', '9'])
    replaceWithSame(reps(1), 'insertText')
    type(weight(1), '45')
    expect(reps(1).value).toBe('9')
    resume()
    tick(1)
    tick(1) // Undo must restore the manual 9, not an automatic seed or blank.
    expect(sets()[1]).toMatchObject({ w: 45, r: 9, done: false, repOrigin: 'manual' })
    tick(1)
    expect(buildCompletedWorkout(useStore.getState().S.active).entries[0].sets[1]).toMatchObject({ w: 45, r: 9, done: true })
  })

  it('keeps a whole-value paste when an earlier correction changes the next resistance through ADP', () => {
    start([[11, 10, 9], [10, 9, 8]], { reps: 12 }, { stackWeights: {} })
    type(reps(0), '10')
    tick(0)
    expect(values()).toEqual(['10', '11', '10'])
    replaceWithSame(reps(1), 'insertFromPaste')
    type(reps(0), '6')
    expect(sets()[1].w).toBe(45)
    expect(reps(1).value).toBe('11')
    tick(1)
    expect(sets()[1]).toMatchObject({ w: 45, r: 11, done: true })
  })

  it('keeps a same-value IME edit on one limb without accepting the untouched other limb', () => {
    const pair = (l, r) => ({ w: 50, r: l + r, done: true, sides: {
      L: { w: 50, r: l, done: true }, R: { w: 50, r, done: true },
    } })
    start([[pair(15, 10)], [pair(14, 13)]], { side: true, repsMin: 16, reps: 30, sets: 1 })
    expect(values()).toEqual(['16', '14'])
    replaceWithSame(reps(0), 'insertCompositionText')
    type(weight(1), '45')
    expect(values()).toEqual(['16', ''])
    tick(0)
    expect(sets()[0].sides.L).toMatchObject({ w: 45, r: 16, done: true })
    expect(sets()[0].sides.R.done).toBe(false)
  })

  it('shows editable targets in the numeric inputs without accepting or revealing anything on focus or blur', () => {
    const before = start()
    expect(values()).toEqual(['16', '15', '12'])
    expect(reps(0).getAttribute('aria-label')).toBe('Set 1: Reps')
    expect(rows().map((_, i) => reps(i).disabled)).toEqual([false, true, true])
    expect(rows().map(el => el.querySelector('[role=checkbox]').getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(container.querySelector('.planline').textContent).toBe('Plan: 3 sets')
    act(() => { reps(0).focus(); reps(0).blur() })
    tick(1)
    expect(useUI.getState().timer).toBeNull()
    expect(clone(useStore.getState().S.active.entries)).toEqual(before)
    resume()
    expect(values()).toEqual(['16', '15', '12'])
    expect(outboundState(useStore.getState().S).active.entries[0].sets.map(s => s.r)).toEqual([14, 14, 14])
  })

  it('retains a zero draft across recovery and accepts an above-range correction in Polish', () => {
    try {
      _setLangState('pl', pl)
      start()
      expect(reps(0).getAttribute('aria-label')).toBe('Seria 1: Powt.')
      expect(rows()[0].querySelector('[role=checkbox]').getAttribute('aria-label')).toBe('Seria 1 zrobiona')
      type(reps(0), '0')
      resume()
      tick(0)
      expect(useUI.getState().toastMsg).toBe('Wpisz liczbę powtórzeń większą od zera.')
      expect(reps(0).value).toBe('0')
      expect(sets()[0].done).toBe(false)
      type(reps(0), '20')
      tick(0)
      expect(sets()[0]).toMatchObject({ r: 20, repOrigin: 'manual', done: true })
    } finally { _setLangState('en', {}) }
  })

  it.each([[0, 15], [1, 17]])('steps directly from the visible target and protects the resulting draft (button %i)', (button, r) => {
    start()
    act(() => rows()[0].querySelectorAll('.r button')[button].click())
    expect(sets()[0]).toMatchObject({ r, repOrigin: 'manual', done: false })
    type(weight(0), '45')
    expect(values()).toEqual([String(r), '', ''])
  })

  it('logs the displayed goal ahead of previous reps, restoring only untouched suggestions on Undo', () => {
    start()
    const seed = sets()[0].r
    tick(0)
    resume()
    expect(sets()[0]).toMatchObject({ r: 16, done: true })
    tick(0)
    expect(sets()[0]).toMatchObject({ r: seed, done: false })
    expect(reps(0).value).toBe('16')
    tick(0)
    type(reps(0), '13')
    tick(0)
    expect(sets()[0]).toMatchObject({ r: 13, repOrigin: 'manual', done: false })
    tick(0)
    tick(1)
    expect(sets()[1]).toMatchObject({ r: 15, done: true })
    expect(values()).toEqual(['13', '15', '12'])
  })

  it.each([13, 16])('keeps partial Finish and the next prescription factual after logging %i', r => {
    start(undefined, {}, { wc: { steppers: false }, restSec: 60 })
    expect(rows()[0].querySelector('.r button')).toBeNull()
    if (r !== 16) type(reps(0), String(r))
    tick(0)
    expect(values()).toEqual([String(r), '15', '12'])
    const { S } = useStore.getState()
    expect(useUI.getState().timer.total).toBe(60)
    expect(restNextLine(S, 0)).toMatch(/, 50 kg$/)
    expect(restStartText(S, 0)).toBe('Set 2, 50 kilos')
    const saved = buildCompletedWorkout(S.active)
    const after = { ...S, active: null, workouts: [...S.workouts, saved] }
    const [first, ...open] = saved.entries[0].sets
    expect(first).not.toHaveProperty('repSeed')
    expect(first).not.toHaveProperty('repOrigin')
    expect(open.map(s => [s.done, s.r])).toEqual(r === 16 ? [[false, 15], [false, 15]] : [[false, 13], [false, 13]])
    const [summary] = finishCompare(after, saved)
    expect(summary.today).toEqual([{ w: 50, r }])
    expect(summary.last.map(s => s.r)).toEqual([14, 14, 10])
    const [next] = buildSessionEntries({ ...after, active: { start: saved.completedAt + 1 } }, S.routines[0])
    expect(summary.next).toMatchObject({ w: next.sets[0].w, r: next.sets[0].r, sets: next.sets.length })
  })

  it('leaves the earned assistance-floor plan and the existing mass question intact', () => {
    const floor = r => ({ w: 5, r, done: true, floor: 5 })
    const [entry] = start([[10, 8, 8, 6].map(floor), [9, 9, 8, 7].map(floor)],
      { id: '0017', sets: 4, repsMin: 6, reps: 10 }, { stackWeights: { '0017': { weights: [5, 10] } } })
    expect(entry.target).toMatchObject({ weight: 5, sets: 4, reps: 8 })
    expect(values()).toEqual(['11', '10', '9', '8'])
    tick(0)
    resume()
    expect(useStore.getState().S.active.massPrompt).toBe('pending')
    tick(1)
    expect(sets()[0]).toMatchObject({ w: 5, r: 11, floor: 5, done: true })
    expect(sets()[1]).toMatchObject({ w: 5, r: 8, done: false })
  })

  it('accepts either side independently, keeps weights paired and copies only a still-hidden side', () => {
    const pair = (l, r) => ({ w: 50, r: l + (r ?? 8), done: r != null, sides: {
      L: { w: 50, r: l, done: true }, R: { w: 50, r: r ?? 8, done: r != null },
    } })
    start([[pair(12, 10)], [pair(11, 13), pair(9)]], { side: true, repsMin: 16, reps: 30, sets: 2 })
    expect(values()).toEqual(['13', '14', '10', ''])
    type(weight(1), '45')
    expect(values()).toEqual(['', '', '', ''])
    type(weight(0), '50')
    tick(1)
    resume()
    expect(sets()[0].sides.R).toMatchObject({ r: 14, done: true })
    const { S } = useStore.getState()
    expect(finishCompare(S, buildCompletedWorkout(S.active))[0].today).toEqual([{ w: 50, r: 14, side: 'R' }])
    expect(weight(0).disabled && weight(1).disabled && reps(2).disabled).toBe(true)
    expect(reps(0).value).toBe('13')
    type(reps(0), '11')
    tick(1)
    expect(values()).toEqual(['11', '14', '10', ''])
    tick(0)
    tick(1)
    expect(reps(2).disabled).toBe(false)
    tick(3)
    expect(sets()[1].sides.R).toMatchObject({ r: 14, done: true })
    tick(2)
    expect(sets()[1]).toMatchObject({ r: 24, done: true, sides: { L: { r: 10 } } })
  })

  it('refuses a stale tick when blur changes the load, allowing a fresh tick to copy the previous actual', () => {
    start()
    tick(0)
    enter(weight(1), '45')
    expect(reps(1).value).toBe('15')
    tick(1)
    expect(sets()[1]).toMatchObject({ w: 45, done: false })
    expect(reps(1).value).toBe('')
    tick(1)
    expect(sets()[1]).toMatchObject({ w: 45, done: true, r: 16 })
    tick(1)
    enter(weight(1), '50')
    tick(1)
    expect(sets()[1].done).toBe(false)
    expect(reps(1).value).toBe('15')
  })

  it('settles a pending rep correction without turning a tap on the next target into a blank copy', () => {
    start([[11, 10], [10, 9]], { reps: 12 }, { stackWeights: {} })
    tick(0)
    enter(reps(0), '14')
    expect(reps(1).value).toBe('11')
    const button = rows()[1].querySelector('[role=checkbox]')
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { if (button.dispatchEvent(down)) reps(0).blur() })
    act(() => button.click())
    expect(sets()[0]).toMatchObject({ r: 14, done: true })
    expect(sets()[1]).toMatchObject({ w: 55, done: false })
    expect(reps(1).value).toBe('')
  })

  it('follows live ADP increases and regressions without losing a revealed draft on correction or resume', () => {
    start([[11, 10, 9], [10, 9, 8]], { reps: 12 }, { stackWeights: {}, restSec: 60 })
    expect(values()).toEqual(['12', '11', '10'])
    type(reps(0), '14')
    tick(0)
    resume()
    expect(sets().map(s => s.w)).toEqual([50, 55, 55])
    expect(values()).toEqual(['14', '', ''])
    act(() => rows()[1].querySelector('.r button').click())
    expect(sets()[1].repOrigin).toBe('revealed')
    const revealed = reps(1).value
    type(reps(0), '6')
    expect(sets().map(s => s.w)).toEqual([50, 45, 45])
    expect(values()).toEqual(['6', revealed, ''])
    type(reps(0), '10')
    resume()
    expect(sets().map(s => s.w)).toEqual([50, 50, 50])
    expect(values()).toEqual(['10', revealed, '10'])
  })

  it('remaps work across a collapsing and returning ramp without stepping or accepting a stale suggestion', () => {
    start(undefined, { warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] },
      { stackWeights: { '2330': { weights: [10, 25, 50] } } })
    expect(values()).toEqual(['5', '16', '15', '12'])
    enter(weight(1), '10')
    act(() => rows()[1].querySelector('.r button').click())
    expect(values()).toEqual(['', '', ''])
    enter(weight(0), '50')
    tick(0)
    expect(values()).toEqual(['5', '16', '15', '12'])
    enter(weight(1), '40')
    tick(1)
    expect(useUI.getState().toastMsg).toBe('Enter an available weight.')
    expect(sets().some(s => s.done)).toBe(false)
    expect(sets()[1].w).toBe(50)
    enter(weight(1), '')
    tick(1)
    expect(useUI.getState().toastMsg).toBe('Enter a valid weight')
    expect(sets().find(s => !s.warmup)).toMatchObject({ w: null, done: false })
  })

  it('checks the prospective target for typos and logs it only after explicit confirmation', () => {
    start([[10, 4], [9, { w: 45, r: 20, done: true }]])
    tick(0)
    expect(reps(1).value).toBe('5')
    tick(1)
    expect(container.textContent).toContain('Reps: 5 is under a third of last time’s 20.')
    choose('Fix it')
    expect(sets()[1]).toMatchObject({ r: 11, done: false })
    tick(1)
    choose('Log as typed')
    expect(sets()[1]).toMatchObject({ r: 5, done: true })
  })

  it('rechecks the workout, owner and still-displayed target on a delayed confirmation', () => {
    start([[10, 4], [9, { w: 45, r: 20, done: true }]])
    tick(0)
    tick(1)
    const confirm = useUI.getState().sheets.at(-1).render(() => {}).props.onCancel
    const { S } = useStore.getState()
    for (const change of [
      s => { s.active.id = 'new' },
      s => { s.active.entries[0].id = '0025' },
      s => { s.active.entries[0].sets[1].w = 45 },
      s => { s.workouts[0].entries[0].sets[1].r = 8 },
    ]) {
      const next = clone(S)
      change(next)
      act(() => useStore.setState({ S: next }))
      act(() => confirm())
      expect(sets()[1].done).toBe(false)
    }
    act(() => useStore.setState({ S, user: { id: 'other-owner' } }))
    act(() => confirm())
    expect(sets()[1].done).toBe(false)
    act(() => useStore.setState({ user: null }))
  })

  it('keeps Hold each rep on its own count and reserves goal acceptance for the Cards checkbox', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    try {
      start(undefined, { repHold: 2 })
      act(() => container.querySelector('.tempo-tag').click())
      expect(container.querySelector('.tempo-stage').textContent).toContain('14 reps')
      type(container.querySelector('#modal-root .cfgrow input'), '2')
      choose('Start')
      act(() => vi.advanceTimersByTime(15000))
      choose('Tick the set')
      expect(sets()[0]).toMatchObject({ r: 14, done: false })
      expect(useUI.getState().toastMsg).toBe('Enter a positive rep count.')
      tick(0)
      expect(sets()[0]).toMatchObject({ r: 16, done: true })
    } finally { vi.useRealTimers() }
  })
})

describe('live Cards', () => {
  it('keeps reps hidden when tapping a toast over the stepper on Android', async () => {
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android' })
    try {
      mount([entry('0025', [{ ...work(40), r: 10 }], { reps: 10 })], { workoutView: 'cards', hideSuggestedReps: true })
      await act(async () => root.render(<MemoryRouter><Workout /><RestTimer /><Toast /></MemoryRouter>))
      tick(0)
      const toast = container.querySelector('#toast.show')
      expect(toast.textContent).toBe('Enter a positive rep count.')
      toast.getBoundingClientRect = () => ({ left: 106, right: 314, top: 765, bottom: 806 })
      const minus = rows()[0].querySelector('.r button')
      const tap = () => act(() => {
        const event = new Event('touchstart', { bubbles: true, cancelable: true })
        event.changedTouches = [{ clientX: 250, clientY: 786 }]
        if (minus.dispatchEvent(event)) minus.click()
      })
      tap()
      expect(reps(0).value).toBe('')
      expect(sets()[0]).toMatchObject({ w: 40, r: 10, done: false })
      act(() => useUI.getState().dismissToast())
      tap()
      expect(reps(0).value).toBe('10')
    } finally { vi.unstubAllGlobals() }
  })

  function swap(index, id) {
    const ui = useUI.getState
    const sheet = () => ui().sheets.at(-1).render(() => {}).props
    act(() => container.querySelectorAll('.exhd [title=More]')[index].click())
    const action = sheet().sections[0].items.find(x => x?.label === 'Swap exercise')
    act(() => ui().closeAll())
    act(() => action.onClick())
    act(() => sheet().onPick(EXIDX[id], true))
    expect(useStore.getState().S.active.entries[index].id).toBe(id)
  }

  it('compares a scheduled swap with the replacement range and keeps each row’s rest', () => {
    const routine = { id: 'r', ex: [{ id: BENCH, sets: 3, repsMin: 8, reps: 12, restSec: 60 }] }
    const rows = [75, 45, 30].map(rest => ({ w: 15, r: 6, rest }))
    const plan = { rid: 'r', d: todayISO(), unit: 'kg', ex: [{ id: BENCH, rows }] }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', sessionTargets: { t: plan } }
    const [source] = buildSessionEntries(S, routine)
    expect(source.sets[0]).toMatchObject({ prescribedReps: 6, restSec: 75 })
    mount([{ ...source, rid: 'r' }], S, 'r')
    const ui = useUI.getState
    swap(0, '2330')
    expect(useStore.getState().S.active.entries[0]).toMatchObject({ id: '2330', planned: { repsMin: 8, reps: 12 } })
    type(weight(0), '20')
    type(reps(0), '7')
    tick(0)
    expect(sets()[0]).toMatchObject({ done: true, plannedRest: 75 })
    expect(ui().timer.total).toBe(105)
    act(() => ui().skipRest())
    type(reps(1), '8')
    tick(1)
    expect(ui().timer.total).toBe(45)
  })

  it.each([[7, 8, 60, false], [8, 7, 90, true]])(
    'keeps rounds separate across Undo and swap after %i then %i reps',
    (first, second, rest, reopen) => {
      const group = { sg: 'pair', sgRest: 60, sgGap: 5, sets: 3, weight: 15, repsMin: 8, reps: 12 }
      const routine = { id: 'pair', ex: [{ ...group, id: '2330' }, { ...group, id: '0294' }] }
      const S = { ...clone(DEF), routines: [routine], workoutView: 'cards' }
      mount(buildSessionEntries(S, routine), S, routine.id)
      const ui = useUI.getState
      type(reps(0), String(first))
      tick(0)
      type(reps(3), '10')
      tick(3)
      expect(ui().timer.total).toBe(first < 8 ? 90 : 60)
      type(reps(1), String(second))
      tick(1)
      const gap = ui().timer
      expect(gap.total).toBe(5)
      tick(3)
      swap(1, BENCH)
      expect(ui().timer).toBe(gap)
      act(() => ui().skipRest())
      if (reopen) {
        const saved = clone(useStore.getState().S)
        act(() => root.render(null))
        useStore.setState({ S: saved })
        act(() => root.render(<MemoryRouter><Workout /><RestTimer /></MemoryRouter>))
      }
      type(weight(3), '15')
      type(reps(3), '10')
      tick(3)
      expect(ui().timer.total).toBe(rest)
      const active = useStore.getState().S.active
      expect(active.entries[1].sets[0]).toMatchObject({ restRound: 2, closesRound: true, plannedRest: 60 })
      expect(sets().slice(0, 2).map(s => [s.restRound, s.r])).toEqual([[1, first], [2, second]])
      expect(JSON.stringify(buildCompletedWorkout(active))).not.toMatch(/swappedThroughRound|restRound|closesRound/)
    })

  it.each([[2, 3, 'adp'], [3, 2, 'linear']])('logs side row %i first, then %i, without confusing copy, Forecast and direct entry (%s)', (first, second, prog) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-09T12:00:00Z'))
      const routine = { id: 'pull', ex: [{ id: '2330', side: true, sets: 2, repsMin: 16, reps: 24, prog,
        warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }] }
      const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', hideSuggestedReps: true }
      const d = '2026-10-08', start = Date.parse(d)
      const entries = buildSessionEntries(S, routine)
      entries[0].sets = [14, 9].map(r => ({ w: 30, r: 10 + r, done: true, sides: {
        L: { w: 30, r: 10, done: true }, R: { w: 30, r, done: true },
      } }))
      S.workouts = [buildCompletedWorkout({ id: 'previous', d, start, exposureStart: start, routineId: routine.id, entries }, { end: start + 60000 })]
      mount(buildSessionEntries(S, routine), S, routine.id)
      type(weight(first), '25')
      expect(reps(1).value).toBe('5')
      type(reps(0), '0')
      tick(0)
      expect(sets()[0].sides.L.done).toBe(false)
      tick(1)
      expect(sets()[0].sides.R.done).toBe(true)
      useUI.setState({ toastMsg: '' })
      tick(first)
      expect(useUI.getState().toastMsg).toBe('Enter a positive rep count.')
      expect(sets()[1].sides).toMatchObject({ L: { w: 25, done: false }, R: { w: 25, done: false } })
      const counts = { 2: '11', 3: '17' }
      type(reps(first), counts[first])
      tick(first)
      expect(weight(second).disabled && reps(5).disabled).toBe(true)
      type(reps(second), counts[second])
      tick(second)
      type(weight(4), '30')
      tick(5)
      expect(sets()[2].sides.R).toMatchObject({ w: 30, r: 17, repOrigin: 'copied', done: true })
      expect(reps(4).value).toBe('')
      type(reps(3), '13')
      expect(sets()[1].sides.R.r).toBe(13)
      expect(reps(5).value).toBe('17')
      tick(5)
      expect(reps(5).value).toBe('')
      const minus = () => act(() => rows()[5].querySelector('.r button').click())
      minus()
      expect(reps(5).value).toBe('9')
      minus()
      expect(reps(5).value).toBe('8')
      type(reps(4), '0')
      tick(4)
      expect(sets()[2].sides.L.done).toBe(false)
      type(reps(4), '7')
      tick(4)
      expect(sets()[2].sides.L).toMatchObject({ r: 7, done: true, repOrigin: 'manual' })
      tick(4)
      type(weight(5), '25')
      expect([reps(4).value, reps(5).value]).toEqual(['7', '8'])
    } finally { vi.useRealTimers() }
  })
  it.each([[13, 17], [8, 12]])('conceals the Cards plan %i–%i and guidance through the last manual entry', (repsMin, top) => {
    const routine = { id: 'r', ex: [{ id: '2330', sets: 2, weight: 15, repsMin, reps: top, prog: 'double' }] }
    const entries = buildSessionEntries(DEF, routine)
    entries[0].sets.forEach(s => Object.assign(s, { r: repsMin + 1, done: true }))
    const workouts = [{ id: 'prev', d: '2026-10-08', routineId: 'r', entries }]
    const S = { ...clone(DEF), workouts, routines: [routine], workoutView: 'cards', hideSuggestedReps: true }
    mount(buildSessionEntries(S, routine), S, routine.id)
    const check = () => {
      expect(container.querySelector('.planline').textContent).toBe('Plan: 2 sets')
      const labels = [...container.querySelectorAll('[aria-label], [title]')].map(el => [el.getAttribute('aria-label'), el.title])
      expect([container.textContent, ...labels].join(' ')).not.toMatch(/13–17|8–12|aim for|today 2 ×/)
    }
    check()
    type(reps(0), '11')
    tick(0)
    type(reps(1), '12')
    expect(reps(1).value).toBe('12')
    check()
    tick(1)
    check()
    act(() => useStore.getState().update(s => { s.hideSuggestedReps = false }))
    expect(container.querySelector('.planline').textContent).toBe(`Plan: 2 × ${repsMin}–${top}`)
    expect(container.textContent).toContain('aim for ' + (repsMin + 2))
  })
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
    expect(container.querySelector('.planline').textContent).toBe('Plan: 1 set')
    expect(container.textContent).not.toContain('go for 9')
    act(() => rows()[0].querySelector('.r button').click())
    expect(menu()).toContain('9')
    expect(container.querySelector('.planline').textContent).toContain('1 × 8')
    expect(container.textContent).toContain('go for 9')
  })
  it.each(['en', 'pl'])('keeps a revealed limb in the set menu without disclosing the other suggestion (%s)', lang => {
    _setLangState(lang, lang === 'pl' ? pl : {})
    try {
      const pair = { ...work(20), r: 28, sides: { L: { ...work(20), r: 13 }, R: { ...work(20), r: 15 } } }
      mount([entry(ROW, [pair], { side: true })], { workoutView: 'cards', hideSuggestedReps: true })
      const inputs = container.querySelectorAll('.setrow-side .r input')
      expect([...inputs].map(el => el.value)).toEqual(['', ''])
      act(() => inputs[1].closest('.r').querySelector('button').click())
      expect(inputs[1].value).toBe('15')
      const read = () => {
        act(() => container.querySelector('.setrow-side button.n').click())
        const top = useUI.getState().sheets.at(-1)
        const { subtitle } = top.render(() => {}).props
        act(() => useUI.getState().closeSheet(top.id))
        return { subtitle, text: container.textContent, labels: [...container.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label')),
          values: [...inputs].map(el => el.value) }
      }
      const before = read()
      expect(before.subtitle).toMatch(lang === 'pl' ? /L – · P .*20×15/ : /L – · R .*20×15/)
      expect(sets()[0].sides.L.r).toBe(13)
      act(() => useStore.getState().update(s => {
        const row = s.active.entries[0].sets[0]
        row.sides.L.r = 8
        row.r = 23
      }))
      expect(read()).toEqual(before)
    } finally { _setLangState('en', {}) }
  })

  it.each([[7, 7, 90], [8, 7, 90], [7, 8, 60]])(
    'uses the original uneven round after Skip and rechecking its first member from %i to %i reps',
    (first, corrected, total) => {
      const group = { sg: 'pair', sgRest: 60, sgGap: 5, weight: 15, repsMin: 8, reps: 12, prog: 'adp' }
      const routine = { id: 'pair', ex: [{ ...group, id: '2330', sets: 3 }, { ...group, id: '0294', sets: 1 }] }
      const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', restSec: 60 }
      mount(buildSessionEntries(S, routine), S, routine.id)
      const ui = useUI.getState
      type(reps(0), String(first))
      tick(0)
      expect(ui().timer.total).toBe(5)
      type(reps(3), '10')
      tick(3)
      const running = ui().timer
      expect(running.total).toBe(first < 8 ? 90 : 60)
      tick(0)
      tick(0)
      expect(ui().timer).toBe(running)
      act(() => ui().pauseRest())
      const paused = ui().timer
      tick(0)
      tick(0)
      expect(ui().timer).toBe(paused)
      act(() => ui().skipRest())
      tick(0)
      type(reps(0), String(corrected))
      expect(ui().timer).toBeNull()
      tick(0)
      expect(ui().timer.total).toBe(total)
      expect(sets()[0]).toMatchObject({ restRound: 1, plannedRest: 60, r: corrected })
      expect(sets()[0].closesRound).toBeUndefined()
      expect(useStore.getState().S.active.entries[1].sets[0]).toMatchObject({ restRound: 1, closesRound: true })
    })

  it('applies adaptive rest only at eligible starts across edits, rechecks, controls and Skip', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const rows = [work(10), work(10), work(10)]
      mount([entry(BENCH, rows, { repsMin: 10, reps: 15 })], { workoutView: 'cards', restSec: 60 })
      const ui = useUI.getState
      tick(0)
      const first = ui().timer
      expect(first.total).toBe(90)
      type(reps(0), '10')
      tick(0)
      tick(0)
      expect(ui().timer).toBe(first)
      act(() => ui().addRest(15))
      expect(ui().timer.endsAt).toBe(first.endsAt + 15000)
      act(() => ui().pauseRest())
      act(() => ui().addRest(-15))
      const paused = ui().timer
      expect(paused).toMatchObject({ paused: true, left: 90 })
      tick(0)
      type(reps(0), '9')
      tick(0)
      expect(ui().timer).toBe(paused)
      act(() => ui().resumeRest())
      act(() => ui().skipRest())
      type(reps(0), '10')
      expect(ui().timer).toBeNull()
      tick(0)
      tick(0)
      expect(ui().timer.total).toBe(60)
      act(() => ui().stopRest())
      type(reps(0), '9')
      expect(ui().timer).toBeNull()
      tick(0)
      tick(0)
      expect(ui().timer.total).toBe(90)
      act(() => ui().skipRest())
      tick(1)
      expect(ui().timer.total).toBe(90)
      expect(sets().map(row => row.plannedRest)).toEqual([60, 60, undefined])
    } finally { vi.useRealTimers() }
  })

  it('saves the original 120 s rest through +15 and Skip, then shows 155 s and +35 s', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      mount([entry(BENCH, [work(10), work(10)])], { workoutView: 'cards', restSec: 120 })
      tick(0)
      expect(useUI.getState().timer.total).toBe(120)
      act(() => container.querySelector('#timer [aria-label="More time, 15 seconds"]').click())
      expect(useUI.getState().timer.total).toBe(135)
      expect(container.querySelector('#timer .t').textContent).toBe('2:15')
      act(() => container.querySelector('#timer .skip').click())
      expect(useUI.getState().timer).toBeNull()
      expect(sets()[0].plannedRest).toBe(120)
      vi.setSystemTime(Date.now() + 155000)
      tick(1)
      const saved = buildCompletedWorkout(useStore.getState().S.active)
      expect([...savedIntervals(saved).values()]).toMatchObject([{ i: 1, seconds: 155, diff: 35 }])
    } finally { vi.useRealTimers() }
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
  it('displays the exact selected pin including hundredths', () => {
    mount([entry('0017', [work(6.25)])], { workoutView: 'cards', stackWeights: { '0017': { weights: [0, 6.25] } } })
    expect(weight(0).value).toBe('6.25')
  })
  const assistancePins = Array.from({ length: 20 }, (_, i) => 5 * (i + 1))
  it.each([
    ['0017', 80, 5, 75.1, 4, 75.1, 'hold'],
    ['0841', 72, 2.5, 3, 7, 0, 'down'],
    ['2330', 80, 1, 38.1, 7, 37, 'down'],
    ['2330', 80, 1, 37.9, 13, 39, 'up'],
    // 81.25 × 70% = 56.875, rounded to 56.88 before selecting the step.
    ['2330', 80, 1.25, 81.25, 2, 57.5, 'down', 10],
    ['2330', 80, 1.25, 81.25, 2, 57.5, 'down', 10, [56.25, 57.5, 81.25]],
    ['0017', 50, 5, 45, 6, 45, 'hold', 8, assistancePins],
  ])('uses the nearest native step or pin in Live, Finish and Start for %s at mass %i, step %s and actual %s (#%#)', async (id, mass, inc, w, r, expected, kind, repsMin = id === '0017' ? 6 : 8, weights) => {
    const routine = { id: 'r', ex: [{ id, sets: 2, repsMin, reps: id === '0017' ? 10 : 12, inc, prog: 'adp' }] }
    const S = { ...clone(DEF), workoutView: 'cards', routines: [routine],
      bodyweight: [{ d: todayISO(), ins: [{ w: mass, at: '00:00', id: 'b' }] }] }
    if (weights) S.stackWeights = { [id]: { weights } }
    await act(async () => mount(buildSessionEntries(S, routine), S, routine.id))
    act(() => useStore.getState().update(s => { s.active.mass = mass; s.active.d = todayISO() }))
    type(weight(0), String(w))
    type(reps(0), String(r))
    tick(0)
    const { active } = useStore.getState().S
    expect(sets()[0]).toMatchObject({ w, r, done: true })
    const end = Date.now()
    const saved = buildCompletedWorkout(active, { end })
    const after = { ...S, workouts: [saved], active: null }
    const [{ next }] = finishCompare(after, saved)
    const [start] = buildSessionEntries({ ...after, active: { id: 'next', start: end + 1 } }, routine)
    expect([sets()[1].w, next.w, next.kind, start.sets[0].w]).toEqual([expected, expected, kind, expected])
  })
  it('shows the actual off-grid ADP hold before the rack has been configured', () => {
    const routine = { id: 'r', ex: [{ id: BENCH, sets: 2, repsMin: 6, reps: 10, prog: 'adp', inc: 2.5 }] }
    const S = { ...clone(DEF), unit: 'kg' }
    const [last] = buildSessionEntries(S, routine)
    last.sets[0] = { w: 12.25, r: 8, done: true }
    const d = '2026-10-08', start = Date.parse(d)
    S.workouts = [buildCompletedWorkout({ id: 'y', d, start, exposureStart: start, entries: [last] }, { end: start + 60000 })]
    mount(buildSessionEntries(S, routine), { workoutView: 'cards', workouts: S.workouts })
    expect(sets()[0].w).toBe(12.25)
    expect(weight(0).value).toBe('12.25')
    tick(0)
    expect(sets()[0]).toMatchObject({ w: 12.25, done: true })
    expect(weight(1).value).toBe('12.25')
    act(() => rows()[1].querySelectorAll('.w button')[1].click())
    expect(sets()[1].w).toBe(14.8)
  })
  it('rejects a malformed paste without committing a positive prefix or consuming a later tap', () => {
    mount([entry('0025', [work(70), work(70)])], { workoutView: 'cards', plates: { kg: { 10: 1, 25: 1 } } })
    for (const text of ['9x0', '−90', '90.0.0', '75']) {
      enter(weight(0), text)
      tick(0)
      expect(sets()[0]).toMatchObject({ done: false, w: 70 })
    }
    type(weight(0), '75')
    const checkbox = rows()[0].querySelector('[role=checkbox]')
    act(() => checkbox.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    tick(0)
    expect(sets()[0]).toMatchObject({ done: true, w: 70 })
    act(() => rows()[1].querySelectorAll('.w button')[1].click())
    expect(sets()[1].w).toBe(90)
  })

  it('rejects assistance at body weight and explains the constraint', () => {
    mount([entry('0017', [work(20), work(20)])], { workoutView: 'cards', stackWeights: { '0017': { weights: [20, 80] } } })
    act(() => useStore.getState().update(s => { s.active.mass = 80 }))
    enter(weight(0), '80')
    tick(0)
    expect(sets()[0]).toMatchObject({ done: false, w: 20 })
    expect(useUI.getState().toastMsg).toMatch(/less than.*body weight/i)
  })

  it('explains missing weight, off-list paste and excessive assistance in Polish', () => {
    try {
      _setLangState('pl', pl)
      mount([entry('0017', [work(null)])], { workoutView: 'cards', stackWeights: { '0017': { weights: [5, 15, 80] } } })
      act(() => useStore.getState().update(s => { s.active.mass = 80 }))
      tick(0)
      expect(useUI.getState().toastMsg).toBe('Podaj prawidłową wagę')
      for (const text of ['−5', '-5', '1e5', '6', '80']) {
        enter(weight(0), text)
        tick(0)
        expect(sets()[0]).toMatchObject({ done: false, w: null })
        expect(useUI.getState().toastMsg).toBe(text === '80' ? 'Wspomaganie musi być mniejsze niż masa ciała.' : 'Wpisz dostępny ciężar.')
      }
    } finally { _setLangState('en', {}) }
  })

  it('steps through the timed per-hand rack and commits the decimal comma', () => {
    const S = { ...clone(DEF), workoutView: 'cards', dumbbells: { kg: { weights: [10, 12.25, 14] } } }
    const r = { id: 'r', ex: [{ id: BENCH, dbLoad: 'each', mode: 'time', sec: 30, inc: 5, sets: 1, prog: 'time' }] }
    try {
      _setLangState('pl', pl)
      mount(buildSessionEntries(S, r), S)
      const load = container.querySelector('.r.dec input')
      type(load, '14')
      const step = dir => act(() => container.querySelectorAll('.r.dec button')[dir].click())
      step(0)
      expect(load.value).toBe('12,25')
      step(0)
      expect(load.value).toBe('10')
      step(1)
      expect(load.value).toBe('12,25')
      step(1)
      expect(load.value).toBe('14')
      type(load, '12,25')
      tick(0)
      expect(sets()[0]).toMatchObject({ w: 12.25, sec: 30, done: true })
    } finally { _setLangState('en', {}) }
  })

  it('does not stamp a refused correction to completed work', () => {
    mount([entry(BENCH, [{ ...work(20), done: true }])], { workoutView: 'cards' })
    const before = useStore.getState().S
    type(reps(0), '0')
    expect(sets()[0].r).toBe(8)
    expect(useStore.getState().S).toBe(before)
    type(reps(0), '9')
    expect(sets()[0].r).toBe(9)
  })

  it('lets a completed rep edit pass through blank without restoring the deleted digit', () => {
    const routine = { id: 'press', ex: [{ id: '2330', sets: 2, weight: 60, repsMin: 8, reps: 10, prog: 'adp' }] }
    const weights = Array.from({ length: 39 }, (_, i) => 5 + i * 2.5)
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', stackWeights: { '2330': { weights } } }
    mount(buildSessionEntries(S, routine), S, routine.id)
    type(reps(0), '1')
    tick(0)
    const timer = useUI.getState().timer
    const input = reps(0)
    enter(input, '')
    expect(input.value).toBe('')
    expect(sets()[0]).toMatchObject({ r: 1, done: true })
    type(input, input.value + '8')
    expect(sets()[0]).toMatchObject({ w: 60, r: 8, done: true })
    expect(sets()[1]).toMatchObject({ w: 60, done: false })
    for (const invalid of ['', '0']) {
      type(input, invalid)
      expect(input.value).toBe('8')
      expect(sets()[0].r).toBe(8)
    }
    expect(useUI.getState().timer).toBe(timer)
  })

  it('uses native increments when correcting history even with a different rack', () => {
    mount([entry(BENCH, [{ ...work(27), done: true }], { inc: 5 })], { workoutView: 'cards', dumbbells: { kg: { weights: [5, 30, 45] } } })
    act(() => useStore.getState().update(s => { s.active.editingWorkoutId = s.active.id }))
    act(() => rows()[0].querySelectorAll('.w button')[1].click())
    expect(sets()[0].w).toBe(32)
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
  it.each([
    ['[role=checkbox]', { w: 40, done: true }],
    ['.w button:last-child', { w: 42.5, done: false }],
    ['.r button:last-child', { w: 40, r: 11, done: false }],
  ])('keeps %s under the pointer until the first weight and its ramp commit', (selector, expected) => {
    const [e] = buildSessionEntries(clone(DEF), { id: 'r', ex: [{ id: '2330', sets: 2, reps: 10, weight: 0,
      inc: 2.5, warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }] })
    mount([e], { workoutView: 'cards', wstep: 2.5 })
    const input = weight(0)
    const button = rows()[0].querySelector(selector)
    enter(input, '40')
    // Android delivers the click to the background if focus moves the button before mouseup.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { if (button.dispatchEvent(press)) input.blur() })
    expect(sets()).toHaveLength(2)
    act(() => button.click())
    expect(sets()[0]).toMatchObject({ warmup: true, done: false })
    expect(sets()[1]).toMatchObject(expected)
    expect(document.activeElement).not.toBe(input)
  })
  it('keeps the tapped side of a completed Own rung through insertion and collapse on blur', () => {
    const routine = { id: 'r', ex: [{ id: '0189', sets: 2, reps: 20, side: true, weight: 15, prog: 'adp',
      warmup: 'own', warmupRows: [50, 60, 75, 90].map((wp, i) => ({ wp, r: 8 - i })) }] }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards',
      stackWeights: { '0189': { weights: Array.from({ length: 39 }, (_, i) => 5 + i * 2.5) } } }
    mount(buildSessionEntries(S, routine), S)
    expect(sets().slice(0, 3).map(s => s.wp)).toEqual([50, 75, 90])
    for (const i of [2, 3, 4, 5]) tick(i)
    const work = weight(6)
    const correct = (side, kg, value, rungs) => {
      const tapped = reps(2 * sets().findIndex(s => s.wp === 90) + side)
      enter(work, kg)
      act(() => tapped.focus())
      expect(sets().filter(s => s.warmup).map(s => s.wp)).toEqual(rungs)
      expect(tapped).toBe(reps(2 * (rungs.length - 1) + side))
      expect(document.activeElement).toBe(tapped)
      type(tapped, value)
      expect(work).toBe(weight(2 * rungs.length))
    }
    correct(0, '17.5', '9', [50, 60, 75, 90])
    expect(sets()[3].sides).toMatchObject({ L: { r: 9 }, R: { r: 5 } })
    correct(1, '15', '4', [50, 75, 90])
    const saved = buildCompletedWorkout(useStore.getState().S.active, { end: Date.now() })
    expect(saved.entries[0].sets.filter(r => r.done)).toMatchObject([
      { w: 10, sides: { L: { r: 6 }, R: { r: 6 } } },
      { w: 12.5, sides: { L: { r: 9 }, R: { r: 4 } } },
    ])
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
  describe.each([[true, true], [true, false], [false, true], [false, false]])('first load (5 available %s, blur first %s)', (legal, blur) => {
    it.each([
      ['.w button:last-child', 55, 10, false],
      ['.r button:last-child', 50, 11, false],
      ['[role=checkbox]', 50, 10, true],
    ])('keeps %s on work one as warmups appear', (action, w, reps, done) => {
      const S = { ...clone(DEF), workoutView: 'cards',
        stackWeights: { 2330: { weights: legal ? [5, 25, 50, 55] : [25, 50, 55] } } }
      const r = { id: 'r', ex: [{ id: '2330', sets: 2, reps: 10, prog: 'adp',
        warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] }] }
      mount(buildSessionEntries(S, r), S)
      const input = weight(0)
      const button = rows()[0].querySelector(action)
      enter(input, '5')
      expect(sets().map(s => s.w)).toEqual([null, null])
      enter(input, '50')
      if (blur) {
        act(() => input.blur())
        expect(sets().map(s => [s.w, s.r, s.done])).toEqual([[25, 5, false], [50, 10, false], [50, 10, false]])
        expect(rows()[1].querySelector(action)).toBe(button)
      }
      act(() => button.click())
      expect(weight(1)).toBe(input)
      expect(sets().map(s => [s.w, s.r, s.done])).toEqual([[25, 5, false], [w, reps, done], [w, 10, false]])
      if (!done) expect(useUI.getState().timer).toBeNull()
    })
  })
  const ownRamp = (weights, warmupRows, side = false) => {
    const r = { id: 'r', ex: [{ id: '2330', sets: 2, reps: side ? 20 : 10, side, sideRestSec: 15,
      inc: 2.5, prog: 'adp', warmup: 'own', warmupRows }] }
    const S = { ...clone(DEF), routines: [r], workoutView: 'cards', stackWeights: { 2330: { weights } } }
    return act(async () => mount(buildSessionEntries(S, r), S, r.id))
  }
  it.each([false, true])('refreshes a noted Own rung when the two loads coincide (typed reps %s)', async typed => {
    await ownRamp(Array.from({ length: 39 }, (_, i) => 5 + i * 2.5), [{ wp: 50, r: 8 }, { wp: 75, r: 5 }])
    const work = weight(0)
    type(work, '15')
    expect(sets().map(s => s.w)).toEqual([7.5, 10, 15, 15])
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].note = 'Check grip' }))
    if (typed) type(reps(1), '9')
    type(work, '7.5')
    expect(sets().map(s => s.w)).toEqual([5, 7.5, 7.5])
    expect(sets()[0]).toMatchObject({ wp: 75, note: 'Check grip', r: typed ? 9 : 5 })
    type(work, '15')
    expect(sets().map(s => s.w)).toEqual([7.5, 10, 15, 15])
    expect(sets()[1]).toMatchObject({ wp: 75, note: 'Check grip', r: typed ? 9 : 5 })
  })
  it.each(['2330', BENCH])('rounds the computed Own warmup before comparing %s stock on edits and Start', async id => {
    const weights = [5, 10, 16.65, 16.66, 16.67]
    const stock = id === BENCH ? { dumbbells: { kg: { weights } } } : { stackWeights: { [id]: { weights } } }
    const routine = { id: 'r', ex: [{ id, sets: 2, repsMin: 8, reps: 12, prog: 'adp',
      ...(id === BENCH ? { dbLoad: 'each' } : {}), warmup: 'own', warmupRows: [{ wp: 60, r: 5 }] }] }
    const S = { ...clone(DEF), ...stock, unit: 'kg', workoutView: 'cards', routines: [routine] }
    await act(async () => mount(buildSessionEntries(S, routine), S, routine.id))
    const work = weight(0)
    for (const [w, warm] of [[16.65, 5], [16.67, 10], [16.66, 10]]) {
      type(work, String(w))
      expect(sets().map(s => s.w)).toEqual([warm, w, w])
    }
    tick(0)
    type(weight(0), '9.99')
    expect(useUI.getState().toastMsg).toContain('Enter an available weight')
    type(reps(1), '10')
    tick(1)
    const end = Date.now()
    const saved = buildCompletedWorkout(useStore.getState().S.active, { end })
    expect(saved.entries[0].sets.slice(0, 2)).toMatchObject([{ done: true, w: 10 }, { done: true, w: 16.66, r: 10 }])
    const after = { ...S, workouts: [saved] }
    expect(finishCompare(after, saved)[0].next.w).toBe(16.66)
    const [start] = buildSessionEntries({ ...after, active: { start: end + 1 } }, routine)
    expect(start.sets.map(s => s.w)).toEqual([10, 16.66, 16.66])
  })
  it.each([
    [{ wp: 50 }, [10, 15, 25, 30], 30, 15],
    [{ wb: true }, [25, 35, 50], 50, 25],
    [null, [10, 15, 25, 30], 30, 15],
  ])('logs a fixed-bar warmup (Own rung %j) and refuses a manual off-list weight', async (rung, weights, work, expected) => {
    const id = 'fixed-curl', customEx = [{ id, n: 'Fixed curl', eq: 'barbell', custom: true }]
    const ramp = rung ? { warmup: 'own', warmupRows: [{ ...rung, r: 8 }] } : { warmupSets: 1 }
    const r = { id: 'r', ex: [{ id, sets: 2, reps: 10, prog: 'adp', ...ramp }] }
    const S = { ...clone(DEF), customEx, routines: [r], workoutView: 'cards',
      loadKind: { [id]: { kind: 'none' } }, stackWeights: { [id]: { weights } } }
    registerCustom(customEx)
    try {
      await act(async () => mount(buildSessionEntries(S, r), S, r.id))
      type(weight(rung ? 0 : 1), String(work))
      expect(sets().map(s => s.w)).toEqual([expected, work, work])
      tick(0)
      expect(sets()[0]).toMatchObject({ done: true, w: expected, r: rung ? 8 : 10 })
      type(weight(0), '20')
      expect(useUI.getState().toastMsg).toContain('Enter an available weight')
      expect(sets()[0].w).toBe(expected)
    } finally { registerCustom([]) }
  })
  it.each(['direct', 'step', 'correct'])('builds the same Own ramp on a %s first work load', async path => {
    await ownRamp([25, 50, 55], [{ wp: 50, r: 5 }])
    const input = weight(0)
    const increase = rows()[0].querySelector('.w button:last-child')
    if (path === 'step') act(() => increase.click())
    if (path === 'correct') type(input, '25')
    if (path !== 'direct') expect(sets().map(s => s.w)).toEqual([25, 25])
    if (path === 'step') act(() => increase.click())
    else type(input, '50')
    expect(sets().map(s => [s.w, s.r])).toEqual([[25, 5], [50, 10], [50, 10]])
    expect(weight(1)).toBe(input)
    expect(weight(2).disabled).toBe(true)
    enter(input, '25')
    tick(1)
    expect(sets().map(s => [s.w, s.done])).toEqual([[25, true], [25, false]])
    expect(weight(0)).toBe(input)
  })
  it.each(['open', 'edited', 'logged'])('restores the second Own rung when the first is %s', async status => {
    await ownRamp([10, 25, 35, 50, 55], [{ wp: 50, r: 8 }, { wp: 75, r: 5 }])
    type(weight(0), '25')
    expect(sets().map(s => s.w)).toEqual([10, 25, 25])
    if (status === 'edited') type(reps(0), '6')
    if (status === 'logged') tick(0)
    const warm = clone(sets()[0])
    const input = weight(1)
    enter(input, '50')
    tick(1)
    expect(sets().map(s => [s.w, s.r, s.done])).toEqual([
      [status === 'open' ? 25 : 10, status === 'edited' ? 6 : 8, status === 'logged'],
      [35, 5, false], [50, 10, true], [50, 10, false],
    ])
    if (status !== 'open') expect(sets()[0]).toEqual(warm)
    expect(weight(2)).toBe(input)
  })
  it('keeps a warmup tap on its Own rung while a focused correction adds another', async () => {
    await ownRamp([10, 25, 35, 50], [{ wp: 50, r: 8 }, { wp: 75, r: 5 }])
    type(weight(0), '25')
    enter(weight(1), '50')
    tick(0)
    expect(sets().map(s => [s.w, s.done])).toEqual([[25, true], [35, false], [50, false], [50, false]])
  })
  it.each(['own', 'auto', 'inherited'])('keeps elapsed rest attached to completed work when a %s custom ramp expands and collapses', source => {
    const warmupRamp = [{ wp: 50, r: 8 }, { wp: 75, r: 5 }]
    const routine = { id: 'r', ex: [{ id: '2330', sets: 2, reps: 10, weight: 5, prog: 'linear', rest: 90,
      ...(source === 'own' ? { warmup: 'own', warmupRows: warmupRamp } : source === 'auto' ? { warmup: 'auto' } : {}) }] }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards', warmupAuto: 'all', warmupRamp,
      stackWeights: { '2330': { weights: [5, 10, 15, 20, 25, 30, 35, 40] } } }
    mount(buildSessionEntries(S, routine), S, routine.id)
    expect(sets().map(s => s.w)).toEqual([5, 5])
    tick(0)
    const timer = clone(useUI.getState().timer)
    expect(timer).toMatchObject({ forSet: 0, forIdx: 0 })
    const performed = clone(sets()[0])
    type(weight(0), '40')
    expect(sets().slice(0, 2).map(s => [s.w, s.wp, s.done])).toEqual([[20, 50, false], [30, 75, false]])
    expect(sets()[2]).toMatchObject({ w: 40, done: true, r: performed.r, at: performed.at })
    expect(useUI.getState().timer).toEqual({ ...timer, forSet: 2 })
    const remapped = useUI.getState().timer
    type(weight(2), '35')
    expect(sets().map(s => s.wp)).toEqual([50, 75, undefined, undefined])
    expect(useUI.getState().timer).toBe(remapped)
    type(weight(2), '5')
    expect(sets().map(s => s.w)).toEqual([5, 5])
    expect(sets()[0]).toMatchObject({ w: 5, done: true, r: performed.r, at: performed.at })
    expect(useUI.getState().timer).toEqual(timer)
  })

  it('leaves another exercise’s rest untouched when an inherited custom ramp expands', () => {
    const routine = { id: 'r', ex: [
      { id: BENCH, sets: 2, reps: 10, weight: 10, prog: 'linear', warmup: 'none', rest: 90 },
      { id: '2330', sets: 2, reps: 10, weight: 5, prog: 'linear' },
    ] }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'list', warmupAuto: 'all',
      warmupRamp: [{ wp: 50, r: 8 }, { wp: 75, r: 5 }], stackWeights: { '2330': { weights: [5, 10, 15, 20, 25, 30, 35, 40] } } }
    mount(buildSessionEntries(S, routine), S, routine.id)
    tick(0)
    const timer = useUI.getState().timer
    expect(timer).toMatchObject({ forIdx: 0, forSet: 0, owner: { id: BENCH } })
    type(weight(2), '40')
    expect(useStore.getState().S.active.entries[1].sets.map(s => s.w)).toEqual([20, 30, 40, 40])
    expect(useUI.getState().timer).toBe(timer)
  })

  it('keeps a logged limb and its switch timer on the same Own rung through a work correction', async () => {
    await ownRamp([], [{ wp: 50, r: 8 }, { wp: 75, r: 5 }], true)
    type(weight(0), '4')
    expect(sets().map(s => s.w)).toEqual([2.5, 4, 4])
    tick(1)
    const warm = clone(sets()[0])
    const timer = useUI.getState().timer
    expect(timer).toMatchObject({ kind: 'switch', forSet: 0 })
    type(weight(2), '10')
    expect(sets().map(s => s.w)).toEqual([5, 2.5, 10, 10])
    expect(sets()[1]).toEqual(warm)
    expect(useUI.getState().timer).toEqual({ ...timer, forSet: 1 })
    tick(3)
    expect(useUI.getState().timer).toBeNull()
  })
  it.each([false, true])('keeps the completed side of a warmup when the work load changes (blur first %s)', blur => {
    const S = { ...clone(DEF), workoutView: 'cards', stackWeights: { '0017': { weights: [0, 5, 20, 25, 30, 40, 45, 80] } } }
    const r = { id: 'r', ex: [{ id: '0017', side: true, sets: 2, repsMin: 16, reps: 24, prog: 'adp',
      warmup: 'own', warmupRows: [{ wp: 50, r: 7 }, { wp: 75, r: 4 }] }] }
    mount(buildSessionEntries(S, r), S)
    act(() => useStore.getState().update(s => { s.active.mass = 80 }))
    const input = weight(1)
    const done = rows()[1].querySelector('[role=checkbox]')
    enter(input, '30')
    if (blur) act(() => input.blur())
    act(() => done.click())
    expect(sets().map(s => s.w)).toEqual([45, 40, 30, 30])
    expect(sets()[2].sides).toMatchObject({ R: { done: true }, L: { done: false } })
    tick(5)
    tick(1)
    type(weight(4), '20')
    expect(sets()[0].sides).toMatchObject({ R: { done: true, w: 45, r: 7 }, L: { done: false, w: 45, r: 7 } })
    expect(sets()[1].sides).toMatchObject({ R: { w: 25, r: 4 }, L: { w: 25, r: 4 } })
  })
  it.each([[25, 75], [30, 5], [25, 27.5]])('checks a typed weight against %i kg when copying reps at %i kg', (last, typed) => {
    const prior = { ...work(last), done: true }
    const workouts = [{ id: 'prior', d: '2026-10-01', start: 1, entries: [entry('2330', [prior, prior])] }]
    mount([entry('2330', [prior, { ...work(last), r: 39 }, work(last)])],
      { workouts, workoutView: 'cards', hideSuggestedReps: true }, null, true)
    type(weight(1), String(typed))
    expect(reps(1).value).toBe('')
    tick(1)
    if (typed !== 27.5) {
      expect(sets()[1].done).toBe(false)
      expect(container.textContent).toContain('Weight: ' + typed + ' kg')
      expect(container.textContent).not.toContain('39')
      act(() => [...container.querySelectorAll('button')].find(b => b.textContent === 'Log as typed').click())
    }
    expect(sets()[1]).toMatchObject({ done: true, w: typed, r: 8, repOrigin: 'copied' })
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
