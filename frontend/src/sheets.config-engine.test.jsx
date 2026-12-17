// @vitest-environment happy-dom
// The engine port's exercise settings: 5/3/1 and accumulation / intensification with their
// training max, "Top set, then % lighter" under back-off sets, and a slot opened and saved
// unchanged writing exactly the config it had.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { EXDB } from './lib/exercises.ts'
import { buildSessionEntry } from './lib/session-start.js'
import { withStack } from './lib/dumbbells.ts'
import { mergeSlotEdit } from './lib/slot-edit.ts'
import { _setLangState } from './lib/i18n-core.ts'
import { freeSwapConfig } from './lib/swap-plan.ts'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { exConfigSheet } from './sheets.jsx'
import { bindUI } from './components/ui.jsx'

const bench = EXDB.find(e => e.id === '0025')   // barbell bench press
const mounted = []
function render(sheet) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push([root, host])
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const open = (cfg, onSave = vi.fn(), ex = bench) => {
  exConfigSheet(ex, cfg, onSave)
  return { host: render(useUI.getState().sheets.at(-1)), onSave }
}
const rowNamed = (host, title) => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)
const pick = (host, rowTitle, label) => {
  act(() => rowNamed(host, rowTitle).click())
  const picker = render(useUI.getState().sheets.at(-1))
  act(() => [...picker.querySelectorAll('button.lrow')].find(el => el.querySelector('.lrow-t')?.textContent === label).click())
}
const field = (host, label) => [...host.querySelectorAll('.stp-w')].filter(w => w.querySelector('.stp-l')?.textContent === label).at(-1)?.querySelector('input.num')
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const button = (host, label) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label)
const save = host => act(() => button(host, 'Save').click())
const saved = onSave => onSave.mock.calls[0][0]
const base = { sets: 3, mode: 'reps', reps: 5, weight: 60 }

describe('exercise settings: training-max rules', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    bindUI(useUI)
    useUI.setState({ sheets: [] })
    useStore.setState(s => ({ S: { ...s.S, unit: 'kg', workouts: [] } }))
    document.body.innerHTML = ''
  })
  afterEach(() => { act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

  it('does not let the previous time increment become a weight increment', () => {
    const cfg = { mode: 'time', sec: 30, secMax: 60, inc: 3, sets: 2, prog: 'time-load', timeLoadWeights: [0, 1] }
    const { host, onSave } = open(cfg, vi.fn(), EXDB.find(e => e.id === '0463'))
    act(() => button(host, 'Reps').click())
    save(host)
    expect(saved(onSave)).toMatchObject({ mode: 'reps' })
    for (const key of ['inc', 'prog', 'secMax', 'timeLoadWeights']) expect(saved(onSave)).not.toHaveProperty(key)
  })

  it('does not auto-keep an invalid timed draft when swiping the sheet away', () => {
    const onSave = vi.fn()
    const cfg = { mode: 'time', sec: 30, secMax: 60, inc: 5, sets: 2, prog: 'time-load', timeLoadWeights: [0, 1] }
    exConfigSheet(EXDB.find(e => e.id === '0463'), cfg, onSave, null, null, null, null, undefined, { keepOnClose: true })
    const host = render(useUI.getState().sheets.at(-1))
    type(field(host, 'Seconds up to'), '30')
    expect(button(host, 'Done').disabled).toBe(true)
    const [root] = mounted.pop()
    act(() => root.unmount())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('configures a timed cycle, accepting decimal commas and preserving unrelated fields on opt-out', () => {
    const plank = EXDB.find(e => e.id === '0463')
    const { host, onSave } = open({ mode: 'time', sec: 45, sets: 2 }, vi.fn(), plank)
    pick(host, 'Rule', 'Time + load')
    expect(['Seconds from', 'Seconds up to', 'Step (seconds)'].map(label => field(host, label).value)).toEqual(['30', '60', '5'])
    type(field(host, 'Seconds from'), '25')
    type(field(host, 'Seconds up to'), '55')
    type(field(host, 'Step (seconds)'), '3')
    act(() => button(host, 'Add several at once').click())
    type(host.querySelector('textarea[aria-label="Weights (kg)"]'), '2,5 1,25 2 1,25 0 1')
    _setLangState('pl')
    try { act(() => button(host, 'Add all').click()) } finally { _setLangState('en') }
    type(field(host, 'Added (kg)'), '1')
    const plus = field(host, 'Added (kg)').closest('.stp-w').querySelectorAll('button')
    act(() => [...plus].at(-1).click())
    expect(field(host, 'Added (kg)').value).toBe('1.25')
    save(host)
    const slot = { ...saved(onSave), future: true }
    expect(slot).toMatchObject({ prog: 'time-load', inc: 3, sec: 25, secMax: 55, weight: 1.25, timeLoadWeights: [0, 1, 1.25, 2, 2.5] })
    const reopened = open(slot, vi.fn(), plank)
    expect(field(reopened.host, 'Seconds up to').value).toBe('55')
    pick(reopened.host, 'Rule', 'No automatic progression')
    save(reopened.host)
    const edited = mergeSlotEdit(slot, saved(reopened.onSave))
    expect(edited).toMatchObject({ prog: 'off', future: true, sec: 25 })
    expect(edited).not.toHaveProperty('secMax')
    expect(edited).not.toHaveProperty('timeLoadWeights')
  })

  it.each([['time', { sec: 30 }, '0'], ['distance', { m: 20 }, '5']])(
    'steps over the configured stack in a %s plan and saves the selected load', (mode, target, lower) => {
      const cable = EXDB.find(e => e.id === '2330')
      useStore.setState(({ S }) => ({ S: { ...S, stackWeights: withStack(S, cable.id, [5, 10, 15, 20]) } }))
      const { host, onSave } = open({ mode, sets: 2, prog: 'off', weight: 5, ...target }, vi.fn(), cable)
      const selector = dir => host.querySelector(`[aria-label="Weight (kg): ${dir}"]`)
      act(() => selector('Decrease').click())
      expect(field(host, 'Weight (kg)').value).toBe(lower)
      if (mode === 'time') act(() => selector('Increase').click())
      act(() => selector('Increase').click())
      expect(field(host, 'Weight (kg)').value).toBe('10')
      save(host)
      expect(saved(onSave)).toMatchObject({ mode, weight: 10 })
    },
  )

  it('keeps the default arithmetic step for an ordinary hold with no load list', () => {
    const { host, onSave } = open({ mode: 'time', sec: 30, sets: 2, prog: 'off', weight: 5 })
    act(() => host.querySelector('[aria-label="Weight (kg): Increase"]').click())
    expect(field(host, 'Weight (kg)').value).toBe('7.5')
    save(host)
    expect(saved(onSave).weight).toBe(7.5)
  })

  it('blocks invalid bounds, steps and unavailable presets without changing the original slot', () => {
    const original = { mode: 'time', sec: 30, secMax: 60, inc: 5, sets: 2, prog: 'time-load', timeLoadWeights: [0, 1], weight: 1 }
    const { host, onSave } = open(original, vi.fn(), EXDB.find(e => e.id === '0715'))
    for (const [label, invalid, valid] of [['Seconds from', '0', '30'], ['Seconds up to', '30', '60'], ['Step (seconds)', '0', '3'], ['Added (kg)', '1.5', '1']]) {
      type(field(host, label), invalid)
      expect(button(host, 'Save').disabled).toBe(true)
      type(field(host, label), valid)
      expect(button(host, 'Save').disabled).toBe(false)
    }
    act(() => host.querySelector('[aria-label="Remove 1 kg"]').click())
    save(host)
    expect(onSave).not.toHaveBeenCalled()
    expect(original.timeLoadWeights).toEqual([0, 1])
  })

  it.each([
    [{ ...base, side: true, repsMin: 16, reps: 24 }, ['Sets', 'Reps from', 'Reps up to'], { repsMin: 18, reps: 24 }],
    [{ mode: 'time', sets: 2, sec: 45 }, ['Sets', 'Seconds'], { sec: 9 }],
  ])('offers only initial targets for a live addition %j', (seed, labels, result) => {
    const onSave = vi.fn()
    exConfigSheet(bench, null, onSave, null, null, seed, null, 'Add to this workout', { liveAdd: true })
    const host = render(useUI.getState().sheets.at(-1))
    expect([...host.querySelectorAll('.stp-l')].map(e => e.textContent)).toEqual(labels)
    expect(host.querySelector('.lrow, .seg-range, textarea')).toBeNull()
    type(field(host, labels[1]), '9')
    act(() => button(host, 'Add to this workout').click())
    expect(saved(onSave)).toMatchObject({ ...seed, ...result })
  })

  it('starts live Steady bodyweight additions and swaps at four and keeps the six-rep cap', () => {
    const ex = EXDB.find(e => e.id === '0652')
    const routine = { id: 'r', prog: 'steady', ex: [] }
    const onSave = vi.fn()
    exConfigSheet(ex, null, onSave, null, routine, { sets: 2, reps: 10 }, null, 'Add', { liveAdd: true })
    const host = render(useUI.getState().sheets.at(-1))
    type(field(host, 'Reps from'), '4')
    type(field(host, 'Reps up to'), '6')
    act(() => button(host, 'Add').click())
    const st = useStore.getState().S
    const swap = freeSwapConfig({ id: bench.id, sets: 2, repsMin: 4, reps: 6 }, ex.id, st)
    for (const cfg of [saved(onSave), swap]) {
      const built = buildSessionEntry(st, ex.id, cfg, routine)
      expect(built.plan.policy).toBe('steady')
      expect(built.sets.map(s => s.r)).toEqual([4, 4])
      expect(built.target).toMatchObject({ reps: 4, repsMax: 6 })
    }
  })

  it('hands the normalized unsaved plan to Group without writing a standalone slot', () => {
    const onSave = vi.fn(), onGroup = vi.fn()
    exConfigSheet(bench, { ...base, prog: 'adp', repsMin: 8, reps: 12, restSec: 75 }, onSave, null, {}, null, null, null, { onGroup })
    const host = render(useUI.getState().sheets.at(-1))
    type(field(host, 'Sets'), '4')
    type(field(host, 'Reps from'), '10')
    type(field(host, 'Reps up to'), '15')
    act(() => button(host, 'Exercise group').click())
    expect(onSave).not.toHaveBeenCalled()
    expect(saved(onGroup)).toMatchObject({ sets: 4, repsMin: 10, reps: 15, weight: 60, prog: 'adp', restSec: 75 })
  })

  it('picking 5/3/1 and a training max saves prog, tm and the unit it was typed in', () => {
    const { host, onSave } = open(base)
    pick(host, 'Rule', '5/3/1')
    type(field(host, 'Training max (kg)'), '100')
    save(host)
    expect(saved(onSave)).toMatchObject({ prog: 'wendler', tm: 100, tmU: 'kg' })
    expect('tmInc' in saved(onSave)).toBe(false)   // the default step is not written
  })

  it('an empty training max saves no tm, and says where it will start', () => {
    const { host, onSave } = open(base)
    pick(host, 'Rule', '5/3/1')
    expect(host.textContent).toContain('No e1RM yet, so the first session sets the baseline.')
    expect(host.textContent).toContain('Sets and reps come from the week of the cycle.')
    save(host)
    expect(saved(onSave).prog).toBe('wendler')
    expect('tm' in saved(onSave)).toBe(false)
    expect('tmU' in saved(onSave)).toBe(false)
  })

  it('with a logged set, an empty TM shows the one it starts from: 90 % of the best e1RM', () => {
    useStore.setState(s => ({ S: { ...s.S, workouts: [{ id: 'w1', date: '2026-12-01', entries: [{ id: '0025', target: { sets: 1, reps: 5 }, sets: [{ w: 100, r: 1, done: true }] }] }] } }))
    const { host } = open(base)
    pick(host, 'Rule', '5/3/1')
    expect(host.textContent).toMatch(/90% of your best e1RM: 90 kg/)
  })

  it('hides the Weight stepper once a training max decides every weight, and keeps the saved weight', () => {
    const { host, onSave } = open(base)
    expect(field(host, 'Weight (kg)')).toBeTruthy()
    pick(host, 'Rule', '5/3/1')
    // No TM and no e1RM yet: the first session is a baseline at the plan's weight.
    expect(field(host, 'Weight (kg)')).toBeTruthy()
    type(field(host, 'Training max (kg)'), '100')
    expect(field(host, 'Weight (kg)')).toBeUndefined()
    save(host)
    expect(saved(onSave).weight).toBe(60)
  })

  it('"Add each cycle" is written only when it differs from the step', () => {
    const { host, onSave } = open({ ...base, inc: 2.5 })
    pick(host, 'Rule', '5/3/1')
    type(field(host, 'Add each cycle (kg)'), '5')
    save(host)
    expect(saved(onSave).tmInc).toBe(5)
  })

  it('"Add each cycle" steps by the weight step, and the step says it is what weights round to (QA 1.4.7)', () => {
    const { host, onSave } = open({ ...base, inc: 2.5 })
    expect(field(host, 'Step (kg)')).toBeTruthy()
    pick(host, 'Rule', '5/3/1')
    expect(field(host, 'Step (kg)')).toBeUndefined()
    expect(field(host, 'Round to (kg)')).toBeTruthy()
    type(field(host, 'Add each cycle (kg)'), '5')
    const plus = [...field(host, 'Add each cycle (kg)').closest('.stp-w').querySelectorAll('button')].find(b => b.getAttribute('aria-label')?.includes('Increase'))
    act(() => plus.click())
    save(host)
    expect(saved(onSave).tmInc).toBe(7.5)
  })

  it('5/3/1 with a training max hides Sets and Reps, which the cycle decides (QA 1.4.7)', () => {
    const { host, onSave } = open(base)
    expect(field(host, 'Sets')).toBeTruthy()
    pick(host, 'Rule', '5/3/1')
    // No TM and no e1RM: the first session is a baseline at the plan's numbers, so they stay.
    expect(field(host, 'Sets')).toBeTruthy()
    expect(field(host, 'Reps')).toBeTruthy()
    type(field(host, 'Training max (kg)'), '100')
    expect(field(host, 'Sets')).toBeUndefined()
    expect(field(host, 'Reps')).toBeUndefined()
    expect(host.querySelector('[data-cycle-sets]')?.textContent).toBe('Sets and reps come from the week of the cycle.')
    expect(host.textContent.split('Sets and reps come from the week of the cycle.').length).toBe(2)   // said once
    save(host)
    expect(saved(onSave)).toMatchObject({ sets: 3, reps: 5, prog: 'wendler', tm: 100 })   // the plan's numbers are kept
  })

  it('accumulation keeps the Sets stepper: it climbs the plan\'s sets and range', () => {
    const { host } = open({ ...base, reps: 12, repsMin: 8, tm: 100 })
    pick(host, 'Rule', 'Accumulation / intensification')
    expect(field(host, 'Sets')).toBeTruthy()
    expect(host.querySelector('[data-cycle-sets]')).toBeNull()
  })

  it('accumulation keeps its range and writes the More numbers only when changed', () => {
    const { host, onSave } = open({ ...base, reps: 12, repsMin: 8 })
    pick(host, 'Rule', 'Accumulation / intensification')
    expect(field(host, 'Reps from')).toBeTruthy()
    expect(field(host, 'Heavy sets')).toBeUndefined()
    act(() => button(host, 'More').click())
    type(field(host, 'Heavy sets'), '5')
    save(host)
    expect(saved(onSave)).toMatchObject({ prog: 'accumulation', reps: 12, repsMin: 8, intSets: 5 })
    for (const key of ['accPct', 'intReps', 'intPct', 'intWins']) expect(key in saved(onSave)).toBe(false)
  })

  it('a training-max rule offers no back-off sets and no 1RM deload', () => {
    const { host } = open(base)
    pick(host, 'Rule', '5/3/1')
    expect(rowNamed(host, 'Back-off sets')).toBeUndefined()
    expect(field(host, 'Deload 1RM (%)')).toBeUndefined()
  })

  it('is not offered on bodyweight work with nothing added', () => {
    const pullup = EXDB.find(e => e.eq === 'body weight' && !/assist/i.test(e.n))
    const { host } = open({ sets: 3, mode: 'reps', reps: 8, weight: 0 }, vi.fn(), pullup)
    act(() => rowNamed(host, 'Rule').click())
    const picker = render(useUI.getState().sheets.at(-1))
    const names = [...picker.querySelectorAll('button.lrow .lrow-t')].map(el => el.textContent)
    expect(names).not.toContain('5/3/1')
    expect(names).not.toContain('Accumulation / intensification')
  })
})

describe('exercise settings: top set, then % lighter', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    bindUI(useUI)
    useUI.setState({ sheets: [] })
    useStore.setState(s => ({ S: { ...s.S, unit: 'kg', workouts: [] } }))
    document.body.innerHTML = ''
  })
  afterEach(() => { act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

  it('saves the share and the back-off reps', () => {
    const { host, onSave } = open({ ...base, weight: 100, inc: 2.5, backoff: true })
    pick(host, 'Back-off weight', 'Top set, then % lighter')
    expect(host.textContent).toContain('Sets open at 100 → 90 → 90 kg')
    type(field(host, 'Back-off (% of top set)'), '80')
    type(field(host, 'Back-off reps'), '8')
    save(host)
    expect(saved(onSave)).toMatchObject({ backoff: true, backoffPct: 80, backoffReps: 8 })
  })

  it('the default 90 % is written (it is what picks the mode), the top set’s reps are not', () => {
    const { host, onSave } = open({ ...base, weight: 100, inc: 2.5, backoff: true })
    pick(host, 'Back-off weight', 'Top set, then % lighter')
    save(host)
    expect(saved(onSave).backoffPct).toBe(90)
    expect('backoffReps' in saved(onSave)).toBe(false)
  })

  it('back to one step lighter clears both', () => {
    const { host, onSave } = open({ ...base, weight: 100, backoff: true, backoffPct: 85, backoffReps: 8 })
    pick(host, 'Back-off weight', 'One step lighter each set')
    save(host)
    expect(saved(onSave).backoff).toBe(true)
    expect('backoffPct' in saved(onSave)).toBe(false)
    expect('backoffReps' in saved(onSave)).toBe(false)
  })

  it('back-off off drops the % too', () => {
    const { host, onSave } = open({ ...base, weight: 100, backoff: true, backoffPct: 85 })
    act(() => rowNamed(host, 'Back-off sets').querySelector('[role="switch"]').click())
    save(host)
    expect('backoff' in saved(onSave)).toBe(false)
    expect('backoffPct' in saved(onSave)).toBe(false)
  })
})

describe('exercise settings: an existing slot saved unchanged', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    bindUI(useUI)
    useUI.setState({ sheets: [] })
    useStore.setState(s => ({ S: { ...s.S, unit: 'kg', workouts: [] } }))
    document.body.innerHTML = ''
  })
  afterEach(() => { act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

  const cases = {
    'plain linear': { ...base, prog: 'linear', inc: 2.5 },
    'last set to failure': { ...base, lastToFailure: true },
    'picked failure sets': { ...base, failureSets: [1, 3] },
    'all sets to failure': { ...base, failureSets: 'all' },
    'back-off by the step': { ...base, inc: 2.5, backoff: true },
    'back-off by a share': { ...base, inc: 2.5, backoff: true, backoffPct: 85, backoffReps: 8 },
    'ADP with equal endpoints': { ...base, prog: 'adp', repsMin: base.reps },
    'double progression': { sets: 3, mode: 'reps', reps: 12, weight: 40, prog: 'double', repsMin: 8, deloadFactor: 0.8 },
    '5/3/1 with a TM': { ...base, prog: 'wendler', tm: 100, tmU: 'kg', tmInc: 5 },
    'accumulation': { sets: 3, mode: 'reps', reps: 12, weight: 40, prog: 'accumulation', repsMin: 8, tm: 90, tmU: 'kg', accPct: 70, intWins: 3 },
  }
  for (const [name, cfg] of Object.entries(cases)) {
    it(name, () => {
      const { host, onSave } = open(cfg)
      save(host)
      expect(saved(onSave)).toEqual(cfg)
    })
  }
})
