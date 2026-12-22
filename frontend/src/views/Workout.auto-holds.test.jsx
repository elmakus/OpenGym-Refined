// @vitest-environment happy-dom
// Timed holds that run themselves, on the real workout screen and store (lib/auto-holds.js): one
// tap on the first hold, and the rest of the exercise runs by itself; the other side of a per-side
// hold after its switch pause; the chain moving on to a timed exercise after it and stopping at a
// reps one; Stop auto; and a phone that was locked through a whole hold.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI, WORK_KEY, REST_KEY } from '../store/useUI.js'
import { buildCompletedWorkout, savedIntervals } from '../lib/finish-workout.ts'
import { EXIDX } from '../lib/exercises.ts'
import { buildSessionEntries } from '../lib/session-start.js'
import { overlayTakesBack } from '../lib/back.js'
import { finishWorkoutNow } from '../sheets.jsx'
import { beep, vibrate } from '../lib/sound.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const REST = 30
const plank = (n = 3, extra = {}) => ({ id: '1001', target: { mode: 'time', sets: n, sec: 10, restSec: REST, ...extra }, sets: Array.from({ length: n }, () => ({ sec: 10, w: 0, done: false })) })

let root, container

function renderWorkout(entries, over = {}) {
  const S = clone(DEF)
  S.sound = true
  S.autoHolds = true
  Object.assign(S, over)
  S.active = { id: 'auto-test', d: '2026-10-27', start: Date.now(), routineId: null, name: 'Holds', bw: null, cur: 0, entries }
  if (over.workoutView) S.active.workoutView = over.workoutView
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const entriesNow = () => useStore.getState().S.active.entries
const renderCards = (entries, options) => act(async () => { renderWorkout(entries, { ...options, workoutView: 'cards' }) })
const doneOf = (idx = 0) => entriesNow()[idx].sets.map(s => s.done)
const tapStart = () => act(() => container.querySelector('button[aria-label*=": Start set"]').click())
const wait = ms => act(() => { vi.advanceTimersByTime(ms) })
const returnToWorkout = () => {
  act(() => root.render(null))
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const enter = (input, value, blur = false) => act(() => {
  input.focus()
  Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  if (blur) input.blur()
})

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null, countIn: null })
  root = null
  container = null
})
afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  useUI.getState().stopCountIn()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('completion feedback follows publication', () => {
  const tick = () => act(() => container.querySelector('.setrow [role=checkbox]').click())
  function intercept(wrap, action) {
    const { update } = useStore.getState()
    act(() => useStore.setState({ update: wrap(update) }))
    try { action() } finally { act(() => useStore.setState({ update })) }
  }

  it.each(['store', 'producer'])('keeps the final tick quiet on %s refusal and accepts a retry', async refusal => {
    await renderCards([plank(1)])
    const before = useStore.getState().S
    const produced = vi.fn()
    vibrate.mockClear()
    beep.mockClear()
    intercept(update => (mut, push, validate) => update(s => {
      const row = s.active.entries[0].sets[0]
      if (refusal === 'producer') row.sec = 0
      const result = mut(s)
      produced(row.done)
      return result
    }, push, refusal === 'store' ? () => false : validate), tick)
    expect(produced).toHaveBeenCalledExactlyOnceWith(refusal === 'store')
    expect(useStore.getState().S).toBe(before)
    expect(vibrate).not.toHaveBeenCalled()
    expect(beep).not.toHaveBeenCalled()
    expect(useUI.getState()).toMatchObject({ timer: null, work: null, countIn: null, sheets: [], toastMsg: '' })
    tick()
    expect(doneOf()).toEqual([true])
    expect(beep).toHaveBeenCalledWith(true, 1040, 0.12)
    expect(vibrate).toHaveBeenCalledWith(30)
    expect(useUI.getState().sheets).toHaveLength(1)
  })

  it('reserves the first superset advance and its gap for the accepted tick', async () => {
    const routine = { id: 'r', ex: ['0025', '0043'].map(id => ({ id, sets: 2, reps: 10, weight: 50, sg: 'g', sgGap: 15 })) }
    await renderCards(buildSessionEntries(DEF, routine), { routines: [routine] })
    intercept(update => (mut, push) => update(mut, push, () => false), tick)
    expect(doneOf()[0]).toBe(false)
    expect(useStore.getState().S.active.cur).toBe(0)
    expect(useUI.getState().timer).toBeNull()
    tick()
    expect(doneOf()[0]).toBe(true)
    expect(useStore.getState().S.active.cur).toBe(1)
    expect(useUI.getState().timer).toMatchObject({ total: 15, forIdx: 0, forSet: 0 })
  })

  it.each(['draft', 'tick'])('does not continue a measured hold after a refused %s', async refused => {
    await renderCards([plank(2)], { timerFlash: true })
    const flash = useUI.getState().timerFlashId
    const produced = []
    intercept(update => (mut, push, validate) => update(mut, push, (s, prev, result) => {
      const row = s.active.entries[0].sets[0]
      produced.push(row.done ? 'tick' : 'draft')
      return produced.at(-1) !== refused && (!validate || validate(s, prev, result))
    }), () => { tapStart(); wait(10000) })
    expect(produced).toEqual(refused === 'draft' ? ['draft'] : ['draft', 'tick'])
    const row = entriesNow()[0].sets[0]
    expect(!!row.held).toBe(refused === 'tick')
    expect(row.at).toBeUndefined()
    expect(useUI.getState()).toMatchObject({ timer: null, work: null, countIn: null, timerFlashId: flash })
    await act(async () => { await vi.advanceTimersByTimeAsync(50000) })
    expect(doneOf()).toEqual([false, false])
  })
})

describe('holds that start by themselves', () => {
  async function reloadRest(rest = localStorage.getItem(REST_KEY)) {
    act(() => root.render(null))
    useUI.getState().stopRest()
    useStore.setState({ ready: false })
    if (rest) localStorage.setItem(REST_KEY, rest)
    useStore.setState({ ready: true, S: clone(useStore.getState().S) })
    await act(async () => root.render(<MemoryRouter><Workout /></MemoryRouter>))
  }

  it.each(['expiry', 'skip', 'play'])('drops a queued hold withdrawn again after rest restoration (%s)', async action => {
    const routine = { id: 'r', ex: [{ id: '0463', mode: 'time', sets: 3, sec: 30, restSec: 60 }] }
    const ready = useStore.getState().ready
    await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], timedSetOvertime: false })
    const play = i => act(() => container.querySelectorAll('.setgo')[i].click())
    const tick = i => act(() => container.querySelectorAll('.setrow [role=checkbox]')[i].click())
    const ui = useUI.getState
    play(0)
    wait(30000)
    play(1)
    wait(30000)
    expect(doneOf()).toEqual([true, true, false])
    tick(1)
    tick(0)
    wait(60000)
    tick(0)
    const { endsAt } = ui().timer
    try {
      await reloadRest()
      expect(ui().timer).toMatchObject({ endsAt, nextHold: { i: 1, holdUndo: 1 } })
      tick(1)
      wait(4000)
      tick(1)
      expect(entriesNow()[0].sets[1]).toMatchObject({ done: false, holdUndo: 2 })
      expect(ui().timer).toMatchObject({ endsAt, left: 56 })
      if (action === 'skip') act(() => ui().skipRest())
      else wait(56000)
      expect(ui()).toMatchObject({ work: null, countIn: null })
      if (action === 'play') {
        play(1)
        expect(ui().work.owner.i).toBe(1)
        act(() => ui().restartHold())
        expect(ui().countIn.owner.i).toBe(1)
      }
      wait(34000)
      expect(doneOf()).toEqual([true, action === 'play', false])
      act(() => finishWorkoutNow())
      const rows = useStore.getState().S.workouts[0].entries[0].sets
      expect(rows.filter(s => s.done).map(s => s.sec)).toEqual(action === 'play' ? [30, 30] : [30])
    } finally { act(() => useStore.setState({ ready })) }
  })

  it.each([['0463', true, 0, 'stale'], ['0715', true, 1, 'stale'], ['0715', false, 0, 'stale'], ['0715', false, 0, 'renewed']])(
    'respects Undo of the rest destination (%s, auto %s, first %i, %s)', async (id, autoHolds, first, copy) => {
      const side = id === '0715', second = 1 - first
      const routine = { id: 'r', ex: [{ id, mode: 'time', side, sets: 3, sec: 30, restSec: 60, sideRestSec: 10 }] }
      const ready = useStore.getState().ready
      await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], autoHolds, timedSetOvertime: false })
      const play = i => act(() => container.querySelectorAll('.setgo')[i].click())
      const tick = i => act(() => container.querySelectorAll('.setrow [role=checkbox]')[i].click())
      play(first)
      wait(30000)
      const rest = localStorage.getItem(REST_KEY)
      expect(rest).toBeTruthy()
      expect(useUI.getState().timer).toMatchObject({ total: side ? 10 : 60, forSet: first })
      play(second)
      wait(side ? 4000 : 30000)
      if (side) tick(second)
      expect(doneOf().slice(0, 2)).toEqual([true, true])
      tick(second)
      expect(doneOf()[second]).toBe(false)
      const renewed = copy === 'renewed'
      if (renewed) {
        act(() => useUI.getState().stopRest())
        tick(first)
        tick(first)
      }
      try {
        await reloadRest(renewed ? undefined : rest)
        await act(async () => { await vi.advanceTimersByTimeAsync(65000) })
        expect(doneOf()[second]).toBe(renewed)
        act(() => finishWorkoutNow())
        const rows = useStore.getState().S.workouts[0].entries[0].sets
        expect(rows.filter(s => s.done).map(s => s.sec)).toEqual(renewed ? [30, 4] : [30])
      } finally { act(() => useStore.setState({ ready })) }
    })

  it.each([[0, true, 'stale'], [1, true, 'stale'], [1, false, 'stale'], [0, true, 'current'],
    [1, true, 'valid'], [0, false, 'valid'], [1, true, 'replaced'], [0, true, 'new switch']])(
    'restores a timed switch only from a logged side (row %i, auto %s, %s)', async (i, autoHolds, copy) => {
      const routine = { id: 'r', ex: [{ id: '0715', mode: 'time', sets: 1, side: true, sec: 30, sideRestSec: 10 }] }
      const ready = useStore.getState().ready
      await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], autoHolds, timedSetOvertime: false })
      act(() => container.querySelectorAll('.setgo')[i].click())
      wait(30000)
      const rest = localStorage.getItem(REST_KEY)
      const { endsAt } = JSON.parse(rest)
      expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: 10, forSet: i })
      const recheck = copy === 'replaced' || copy === 'new switch'
      const valid = copy === 'valid' || copy === 'new switch'
      const tick = () => act(() => container.querySelectorAll('.setrow [role=checkbox]')[i].click())
      if (copy !== 'valid') {
        tick()
        expect(useUI.getState().timer).toBeNull()
        expect(doneOf()).toEqual([false, false])
        if (recheck) { wait(1000); tick() }
      }
      try {
        await reloadRest(copy === 'stale' || copy === 'replaced' ? rest : undefined)
        if (valid) expect(useUI.getState().timer).toMatchObject({ endsAt: recheck ? endsAt + 1000 : endsAt, forSet: i })
        else {
          expect.soft(useUI.getState().timer).toBeNull()
          expect.soft(localStorage.getItem(REST_KEY)).toBeNull()
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(44000) })
        expect(doneOf()[i]).toBe(valid || recheck)
        expect(doneOf()[1 - i]).toBe(valid)
        expect(useUI.getState()).toMatchObject({ countIn: null, work: null })
      } finally { act(() => useStore.setState({ ready })) }
    })

  async function checkSwitchAfterInsertion(copy, work) {
    const routine = { id: 'r', ex: [{ id: '0189', sets: 2, side: true, sideRestSec: 15, reps: 20, prog: 'adp', weight: 15,
      warmup: 'own', warmupRows: [50, 60, 75, 90].map(wp => ({ wp, r: 5 })) }] }
    const S = { ...clone(DEF), routines: [routine], workoutView: 'cards',
      stackWeights: { '0189': { weights: Array.from({ length: 39 }, (_, i) => 5 + i * 2.5) } } }
    const ready = useStore.getState().ready
    await renderCards(buildSessionEntries(S, routine), S)
    const sets = () => entriesNow()[0].sets
    const rungs = () => sets().filter(s => s.warmup).map(s => s.wp)
    const tick = (i, side = 0) => act(() => container.querySelectorAll('.setrow.side [role=checkbox]')[2 * i + side].click())
    expect(rungs()).toEqual([50, 75, 90])
    const from = work ? 4 : 2, to = from + 1
    if (work) {
      tick(3)
      tick(3, 1)
      tick(4)
      tick(3, 1)
      tick(3)
    } else {
      tick(1)
      tick(2)
    }
    const recorded = i => work ? [sets()[i]] : sets().slice(i - 1, i + 1)
    const before = clone(recorded(from))
    expect(before.at(-1).sides).toMatchObject({ L: { done: true }, R: { done: false } })
    if (!work) expect(before.map(r => r.loadReason.pct)).toEqual([75, 90])
    const stale = localStorage.getItem(REST_KEY)
    const { endsAt } = JSON.parse(stale)
    expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: 15, endsAt, forSet: from })
    const setItem = localStorage.setItem.bind(localStorage)
    let refused = 0
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === REST_KEY && (copy === 'refused' || (copy === 'retry' && !refused))) {
        refused++
        throw new Error('rest write refused')
      }
      setItem(key, value)
    })
    try {
      enter(container.querySelectorAll('.setrow.side .w input')[6], '17.5', true)
      expect(rungs()).toEqual([50, 60, 75, 90])
      expect(sets()[1].loadReason).toMatchObject({ kind: 'ramp', w: 17.5, pct: 60, selected: 10 })
      expect(recorded(to)).toEqual(before)
      expect(useUI.getState().timer).toMatchObject({ endsAt, forSet: to })
      if (copy === 'retry' || copy === 'refused') expect(localStorage.getItem(REST_KEY)).toBe(stale)
      wait(1000)
    } finally { spy.mockRestore() }
    if (copy === 'retry') expect(refused).toBe(1)
    if (copy === 'refused') expect(refused).toBeGreaterThan(1)
    const current = localStorage.getItem(REST_KEY)
    expect(JSON.parse(current).forSet).toBe(copy === 'refused' ? from : to)
    try {
      await reloadRest(copy === 'stale' ? stale : current)
      expect(recorded(to)).toEqual(before)
      expect.soft(useUI.getState().timer).toMatchObject({ kind: 'switch', endsAt, forSet: to })
      if (!work) {
        tick(to - 1)
        expect.soft(useUI.getState().timer).toMatchObject({ endsAt, forSet: to })
      }
      expect(sets()[to]).toEqual(before.at(-1))
      tick(to)
      expect(sets()[to].sides.L.done).toBe(false)
      expect(useUI.getState().timer).toBeNull()
    } finally { act(() => useStore.setState({ ready })) }
  }

  const copies = ['current', 'stale', 'refused', 'retry']
  it.each(copies)('restores a switch to its Own rung after an insertion (%s rest)', copy => checkSwitchAfterInsertion(copy, false))
  it.each(copies)('restores a switch to its work pair after an Own insertion (%s rest)', copy => checkSwitchAfterInsertion(copy, true))

  it.each(['own', 'auto', 'all', 'compounds'].flatMap(source => [false, true].map(rung => [source, rung])))(
    'restores the stale %s timer after a ramp edit (warmup owner: %s)', async (source, rung) => {
      const warmupRamp = rung ? [50, 60, 75, 90].map(wp => ({ wp, r: 5 })) : [{ wp: 50, r: 8 }, { wp: 75, r: 5 }]
      const routine = { id: 'r', ex: [{ id: '2330', sets: 2, reps: 10, restSec: 90, weight: rung ? 15 : 5, prog: 'linear',
        ...(source === 'own' ? { warmup: 'own', warmupRows: warmupRamp } : source === 'auto' ? { warmup: 'auto' } : {}) }] }
      const S = { ...clone(DEF), routines: [routine], warmupAuto: source === 'compounds' ? 'compounds' : 'all', warmupRamp,
        stackWeights: { '2330': { weights: Array.from({ length: 39 }, (_, i) => 5 + i * 2.5) } } }
      const ready = useStore.getState().ready
      await renderCards(buildSessionEntries(S, routine), S)
      const sets = () => entriesNow()[0].sets
      const rows = () => container.querySelectorAll('.setrow')
      const from = rung ? 2 : 0, to = rung ? 3 : 2
      expect(sets().filter(s => s.warmup).map(s => s.wp)).toEqual(rung ? [50, 75, 90] : [])
      act(() => rows()[from].querySelector('[role=checkbox]').click())
      const fact = clone(sets()[from]), initial = clone(useUI.getState().timer)
      expect(fact.done).toBe(true)
      expect(initial.forSet).toBe(from)
      const stale = localStorage.getItem(REST_KEY)
      const setItem = localStorage.setItem.bind(localStorage)
      let refused = 0
      const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (key === REST_KEY) { refused++; throw new Error('rest write refused') }
        return setItem(key, value)
      })
      try {
        wait(2000)
        enter(rows()[rung ? 3 : 0].querySelector('.w input'), rung ? '17.5' : '40', true)
        expect(useUI.getState().timer).toMatchObject({ forSet: to, endsAt: initial.endsAt })
        expect(sets()[to]).toMatchObject({ done: true, w: rung ? fact.w : 40, r: fact.r, at: fact.at })
        expect(refused).toBeGreaterThan(0)
        expect(localStorage.getItem(REST_KEY)).toBe(stale)
      } finally { spy.mockRestore() }
      try {
        await reloadRest(stale)
        expect(useUI.getState().timer).toMatchObject({ forIdx: 0, forSet: to,
          total: initial.total, endsAt: initial.endsAt, left: initial.left - 2 })
        expect(sets()[to]).toMatchObject({ done: true, w: rung ? fact.w : 40, r: fact.r, at: fact.at })
      } finally { act(() => useStore.setState({ ready })) }
    })

  async function checkRoundRest(first, autoHolds, weight, next, { reload, sideRestSec, left = 8 } = {}) {
    const pair = { sets: 2, sg: 'pair', sgGap: 5, sgRest: 60 }
    const routine = { id: 'r', ex: [
      { ...pair, id: '0189', reps: 20, side: true, sideRestSec, prog: 'adp', weight: 17.5,
        warmup: 'own', warmupRows: [50, 60, 75].map(wp => ({ wp, r: 5 })) },
      { ...pair, id: '0463', mode: 'time', sec: 30, prog: 'time', inc: 5 },
    ] }
    const S = { ...clone(DEF), autoHolds, timedSetOvertime: false, routines: [routine], workoutView: 'cards',
      stackWeights: { '0189': { weights: Array.from({ length: 39 }, (_, i) => 5 + i * 2.5) } } }
    await renderCards(buildSessionEntries(S, routine), S)
    act(() => useStore.getState().update(s => { s.active.routineId = routine.id; s.active.exposureStart = s.active.start }))
    const work = side => container.querySelectorAll('.setrow.side')[(entriesNow()[0].sets.length - 2) * 2 + side]
    const tick = side => act(() => work(side).querySelector('[role=checkbox]').click())
    expect(entriesNow()[0].sets.map(s => s.w)).toEqual([7.5, 10, 12.5, 17.5, 17.5])
    const original = clone(entriesNow()[0].sets.at(-2).loadReason)
    expect(original).toEqual({ kind: 'plan', selected: 17.5 })
    enter(work(0).querySelector('.r input'), String(left), true)
    enter(work(1).querySelector('.r input'), '9', true)
    tick(first)
    if (sideRestSec) expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: sideRestSec, forIdx: 0 })
    tick(1 - first)
    expect(useUI.getState().timer).toMatchObject({ total: 5, forIdx: 0 })
    wait(8000)
    if (!autoHolds) tapStart()
    expect(useUI.getState().work?.owner).toMatchObject({ id: '0463', i: 0 })
    wait(30000)
    expect(doneOf(1)).toEqual([true, false])
    const rest = useUI.getState().timer
    expect(rest).toMatchObject({ total: left < 9 ? 90 : 60, forIdx: 1 })
    wait(4000)
    tick(1 - first)
    tick(first)
    expect(entriesNow()[0].sets[3].sides).toMatchObject({ L: { done: false }, R: { done: false } })
    if (reload) {
      await reloadRest()
      expect(useUI.getState().timer).toMatchObject({ endsAt: rest.endsAt, forIdx: 1 })
    }
    enter(work(0).querySelector('.w input'), String(weight), true)
    expect.soft(entriesNow()[0].sets.filter(s => s.warmup)).toHaveLength(weight === 15 ? 2 : 3)
    tick(first)
    expect.soft(useUI.getState().timer).toMatchObject({ endsAt: rest.endsAt, forIdx: 1 })
    tick(1 - first)
    expect.soft(useUI.getState().timer).toMatchObject({ endsAt: rest.endsAt, forIdx: 1 })
    expect(entriesNow()[0].sets.at(-2)).toMatchObject({ loadReason: original, weightOrigin: 'manual', w: weight, restRound: 1 })
    wait(100000)
    expect.soft(doneOf(1)).toEqual([true, false])
    if (next) {
      tick(2)
      if (sideRestSec) expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: sideRestSec, forIdx: 0 })
      tick(3)
      wait(38000)
      expect(doneOf(1)).toEqual([true, true])
    }
    act(() => root.render(null))
    finishWorkoutNow()
    const state = useStore.getState().S
    const [row, hold] = state.workouts[0].entries
    expect(JSON.stringify(state.workouts)).not.toMatch(/loadReason|openingReason|loadBasis|restRound|closesRound/)
    expect(row.sets.find(s => s.done)).toMatchObject({ w: weight, sides: { L: { r: left }, R: { r: 9 } } })
    expect.soft(hold.sets.filter(s => s.done).map(s => s.sec)).toEqual(next ? [30, 30] : [30])
    expect(buildSessionEntries(state, routine)[1].target.sec).toBe(next ? 35 : 30)
  }

  it('keeps the standard round rest when both sides meet the prescribed minimum', () =>
    checkRoundRest(0, true, 15, false, { left: 9 }))

  it.each([[0, true, 15, false], [1, true, 15, false], [0, false, 15, false], [1, true, 22.5, false], [1, true, 15, true]])(
    'keeps the round rest on a paired recheck after an Own edit (side %i, auto %s, %s kg, next round %s)', checkRoundRest)

  it.each([[0, true, false], [1, true, false], [0, false, false], [1, true, true]])(
    'keeps the round rest across recreation before recheck (side %i, auto %s, next round %s)', async (first, autoHolds, next) => {
      const ready = useStore.getState().ready
      try { await checkRoundRest(first, autoHolds, 15, next, { reload: true }) }
      finally { act(() => useStore.setState({ ready })) }
    })

  it.each([[0, false, false], [1, false, false], [0, true, false], [1, true, true]])(
    'keeps the round rest through both rechecks with a side rest (side %i, reload %s, next round %s)', async (first, reload, next) => {
      const ready = useStore.getState().ready
      try { await checkRoundRest(first, true, 15, next, { reload, sideRestSec: 10 }) }
      finally { act(() => useStore.setState({ ready })) }
    })

  it('lets a count-in and a timed superset partner run through a read-only explanation and reopen', async () => {
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android' })
    try {
      const pair = { sets: 2, sg: 'pair', sgGap: 5, sgRest: 60 }
      const routine = { id: 'r', ex: [
        { ...pair, id: '2330', reps: 12, repsMin: 8, weight: 50, prog: 'adp' },
        { ...pair, id: '0463', mode: 'time', sec: 30, prog: 'time', weight: 12.25 },
      ] }
      await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], timedSetOvertime: false })
      const popup = () => document.querySelector('.load-popup')
      const inspect = () => {
        const before = useStore.getState().S
        const { work, countIn, timer } = useUI.getState()
        act(() => container.querySelector('.setrow .n').click())
        const menu = useUI.getState().sheets.at(-1)
        const item = menu.render(() => {}).props.sections[0].items[0]
        expect(item.label).toBe('Why this weight?')
        act(() => { useUI.getState().closeSheet(menu.id); item.onClick() })
        expect(popup().textContent).toContain('50 kg')
        expect(useStore.getState().S).toBe(before)
        expect(useUI.getState()).toMatchObject({ work, countIn, timer, sheets: [] })
      }
      act(() => container.querySelector('.setrow [role=checkbox]').click())
      wait(5000)
      expect(useUI.getState().countIn.owner).toMatchObject({ idx: 1, i: 0 })
      inspect()
      wait(3000)
      const hold = useUI.getState().work
      expect(hold).toMatchObject({ total: 30, owner: { id: '0463', i: 0 } })
      act(() => { expect(overlayTakesBack()).toBe(true) })
      inspect()
      wait(4000)
      expect(useUI.getState().work.endsAt).toBe(hold.endsAt)
      returnToWorkout()
      expect(popup()).toBeNull()
      inspect()
      act(() => { expect(overlayTakesBack()).toBe(true) })
      wait(26000)
      expect(doneOf(1)).toEqual([true, false])
      expect(entriesNow()[1].sets[0]).toMatchObject({ w: 12.25, sec: 30 })
      expect(useUI.getState().timer.total).toBe(60)
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['stale', 'early tick', 'second Undo', 'new Play'])('restores only a deliberate plank after Undo (%s)', async scenario => {
    const routine = { id: 'r', ex: [{ id: '0463', mode: 'time', sets: 2, sec: 30, restSec: 30 }] }
    const ready = useStore.getState().ready
    await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], autoHolds: false, timedSetOvertime: false })
    const tick = () => act(() => container.querySelectorAll('.setrow [role=checkbox]')[1].click())
    tapStart()
    wait(12000)
    act(() => container.querySelector('.setrow [role=checkbox]').click())
    const play = () => {
      act(() => container.querySelectorAll('.setgo')[1].click())
      const saved = localStorage.getItem(WORK_KEY)
      expect(JSON.parse(saved)).toMatchObject({ owner: { id: '0463', i: 1 }, total: 30 })
      return saved
    }
    let saved = play()
    if (scenario === 'early tick') { wait(10000); tick() }
    else wait(30000)
    expect(doneOf()).toEqual([true, true])
    tick()
    if (scenario === 'second Undo' || scenario === 'new Play') saved = play()
    if (scenario === 'second Undo') { wait(30000); tick() }
    expect(doneOf()).toEqual([true, false])
    act(() => root.render(null))
    useUI.getState().stopWork()
    useStore.setState({ ready: false })
    localStorage.setItem(WORK_KEY, saved)
    if (scenario !== 'early tick') vi.setSystemTime(Date.now() + 31000)
    try {
      useStore.setState({ ready: true, S: clone(useStore.getState().S) })
      expect(localStorage.getItem(WORK_KEY)).toBeNull()
      expect(useUI.getState().work).toBeNull()
      expect.soft(doneOf()).toEqual([true, scenario === 'new Play'])
      finishWorkoutNow()
      const history = useStore.getState().S.workouts
      expect(history).toHaveLength(1)
      const rows = history[0].entries[0].sets
      expect(rows.filter(s => s.done).map(s => s.sec)).toEqual(scenario === 'new Play' ? [12, 30] : [12])
      if (scenario !== 'new Play') expect(rows[1]?.at).toBeUndefined()
    } finally { useStore.setState({ ready }) }
  })

  it.each([['0463', 2, 'stale'], ['0463', 3, 'stale'], ['0715', 2, 'current'], ['10565', 3, 'new Play']])(
    'restores only deliberate work after Undo of one timed side (%s, row %i, %s)', async (id, i, copy) => {
      const routine = { id: 'r', ex: [{ id, mode: 'time', sets: 2, side: true, sec: 30, restSec: 30 }] }
      const ready = useStore.getState().ready
      await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], autoHolds: false, timedSetOvertime: false })
      const tick = n => act(() => container.querySelectorAll('.setrow [role=checkbox]')[n].click())
      const play = () => act(() => container.querySelectorAll('.setgo')[i].click())
      tapStart()
      wait(14000)
      tick(0)
      wait(25000)
      tick(1)
      play()
      const stale = localStorage.getItem(WORK_KEY)
      expect(JSON.parse(stale)).toMatchObject({ owner: { id, i }, total: 30 })
      wait(30000)
      expect(doneOf()[i]).toBe(true)
      tick(i)
      expect(doneOf()).toEqual([true, true, false, false])
      if (copy === 'new Play') play()
      const saved = copy === 'stale' ? stale : localStorage.getItem(WORK_KEY)
      act(() => root.render(null))
      useUI.getState().stopWork()
      useStore.setState({ ready: false })
      if (saved) localStorage.setItem(WORK_KEY, saved)
      vi.setSystemTime(Date.now() + 31000)
      try {
        useStore.setState({ ready: true, S: clone(useStore.getState().S) })
        expect(localStorage.getItem(WORK_KEY)).toBeNull()
        expect.soft(doneOf()[i]).toBe(copy === 'new Play')
        finishWorkoutNow()
        const rows = useStore.getState().S.workouts[0].entries[0].sets
        expect(rows.filter(s => s.done).map(s => s.sec)).toEqual(copy === 'new Play' ? [14, 15, 30] : [14, 15])
      } finally { useStore.setState({ ready }) }
    })

  it.each([[1, false], [0, false], [1, true]])('keeps the other hold’s expiry through late delivery (first row %i, Undo %s)', async (first, undo) => {
    const routine = { id: 'r', ex: [
      { id: '0662', sets: 3, reps: 8, bodyweight: true, restSec: 30 },
      { id: '10565', mode: 'time', sets: 2, side: true, sec: 30, restSec: 60 },
    ] }
    const start = Date.now(), ready = useStore.getState().ready
    await renderCards(buildSessionEntries(DEF, routine), { routines: [routine], autoHolds: false, timedSetOvertime: false })
    const go = cur => act(() => useStore.getState().update(s => { s.active.cur = cur }))
    const tick = i => act(() => container.querySelectorAll('.setrow [role=checkbox]')[i].click())
    act(() => useStore.getState().update(s => { s.active.exposureStart = start; s.active.routineId = routine.id }))
    wait(10000)
    tick(0)
    expect(useUI.getState().timer.total).toBe(30)
    act(() => useUI.getState().skipRest())
    go(1)
    wait(8000)
    act(() => container.querySelectorAll('.setgo')[first].click())
    wait(12000)
    tick(first)
    expect(entriesNow()[1].sets[first]).toMatchObject({ sec: 12, at: start + 30000 })
    expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: 10 })
    wait(10000)
    const saved = localStorage.getItem(WORK_KEY)
    expect(JSON.parse(saved)).toMatchObject({ owner: { idx: 1, i: 1 - first }, endsAt: start + 70000 })
    act(() => root.render(null))
    useUI.getState().stopWork()
    useStore.setState({ ready: false })
    localStorage.setItem(WORK_KEY, saved)
    vi.setSystemTime(start + 90000)
    try {
      useStore.setState({ ready: true, S: clone(useStore.getState().S) })
      expect(localStorage.getItem(WORK_KEY)).toBeNull()
    } finally { useStore.setState({ ready }) }
    expect(entriesNow()[1].sets[1 - first]).toMatchObject({ sec: 30, at: start + 70000, plannedRest: 60 })
    expect(doneOf(1)).toEqual([true, true, false, false])
    expect(useUI.getState()).toMatchObject({ work: null, timer: null, countIn: null })
    returnToWorkout()
    go(0)
    wait(65000)
    tick(1)
    wait(15000)
    if (undo) {
      go(1)
      tick(1 - first)
      go(0)
      act(() => useStore.setState({ S: clone(useStore.getState().S) }))
    }
    wait(30000)
    tick(2)
    const w = buildCompletedWorkout(useStore.getState().S.active, { end: Date.now() })
    expect(w.entries[1].sets.find(s => s.at === start + 30000)).toMatchObject({ sec: 12, done: true })
    const intervals = [...savedIntervals(w).values()].map(x => [x.seconds, x.diff])
    expect(intervals).toEqual(undo ? [[45, 15]] : [[60, 30], [85, 25], [45, 15]])
  })

  it('tapping the running row once logs 32 actual seconds, even with rest off', () => {
    const e = plank(1)
    e.sets[0].sec = 45
    renderWorkout([e], { restSec: 0 })
    tapStart()
    wait(32_000)
    act(() => container.querySelector('.setrow [role="checkbox"]').click())
    expect(entriesNow()[0].sets[0]).toMatchObject({ done: true, held: true, sec: 32, at: Date.now() })
    expect(useUI.getState().work).toBeNull()
    wait(20_000)
    expect(entriesNow()[0].sets[0].sec).toBe(32)
  })

  it('keeps the elapsed draft after an earlier Undo, without successful feedback or automatic continuation', () => {
    const e = plank()
    e.sets[0].done = true
    renderWorkout([e])
    act(() => container.querySelectorAll('.setgo')[1].click())
    expect(useUI.getState().work.owner.i).toBe(1)
    act(() => container.querySelector('.setrow [role="checkbox"]').click())
    wait(10_000)
    expect(entriesNow()[0].sets[1]).toMatchObject({ sec: 10, planSec: 10, held: true, done: false })
    expect(useUI.getState()).toMatchObject({ timer: null, work: null, countIn: null })
    expect(entriesNow()[0].sets[1].at).toBeUndefined()
  })

  it.each([null, 0, 5, 6, 10])('checks the timed load %s before Play', w => {
    const e = plank(2)
    e.id = '0289'
    Object.assign(e.sets[0], { w, weightOrigin: 'manual' })
    renderWorkout([e], { dumbbells: { kg: { weights: [5, 10] } } })
    expect(entriesNow()[0].sets[0].w).toBe(w)
    tapStart()
    expect(!!useUI.getState().work).toBe(w !== 6)
  })

  it('will not start an unavailable automatic hold', () => {
    const e = plank(2)
    e.id = '0289'
    Object.assign(e.sets[1], { w: 6, weightOrigin: 'manual' })
    renderWorkout([e], { dumbbells: { kg: { weights: [5, 10] } } })
    tapStart()
    wait(44_000)
    expect(useUI.getState().work).toBeNull()
    expect(doneOf()).toEqual([true, false])
  })

  it.each([['Play', false], ['Play', true], ['Done', false], ['Done', true]])('refuses a bad weight on %s (blur first %s) without consuming a later tap', (action, blur) => {
    const routine = { id: 'r', ex: [{ id: '0289', mode: 'time', sets: 2, sec: 30, dbLoad: 'each', weight: 5 }] }
    const S = { ...clone(DEF), autoHolds: false, workoutView: 'cards', dumbbells: { kg: { weights: [5, 10] } } }
    renderWorkout(buildSessionEntries(S, routine), S)
    const input = container.querySelector('.setrow .r.dec input')
    const button = container.querySelector(action === 'Play' ? '.setgo' : '.setrow [role=checkbox]')
    const before = useStore.getState().S
    enter(input, '6')
    expect(input.value).toBe('6')
    expect(entriesNow()[0].sets[0]).toMatchObject({ w: 5, sec: 30, done: false })
    vibrate.mockClear()
    act(() => button.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    if (blur) act(() => input.blur())
    act(() => button.click())
    expect(useStore.getState().S).toBe(before)
    expect(input.value).toBe('5')
    expect(useUI.getState()).toMatchObject({ timer: null, work: null, countIn: null })
    expect(useUI.getState().toastMsg).toContain('available')
    expect(vibrate).not.toHaveBeenCalled()
    wait(30000)
    expect(entriesNow()[0].sets[0]).toEqual(before.active.entries[0].sets[0])
    act(() => button.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    act(() => button.click())
    if (action === 'Done') expect(entriesNow()[0].sets[0]).toMatchObject({ w: 5, sec: 30, done: true })
    else {
      expect(useUI.getState().work.owner.i).toBe(0)
      enter(input, '10')
      wait(8000)
      act(() => container.querySelector('.setrow [role=checkbox]').click())
      expect(entriesNow()[0].sets[0]).toMatchObject({ w: 10, sec: 8, done: true, held: true })
      expect(doneOf()).toEqual([true, false])
    }
  })

  it.each([[6, 'expiry'], [6, 'Go now'], [5, 'expiry']])('checks a load of %i entered during the count-in before %s', (weight, action) => {
    renderWorkout([{ ...plank(2), id: '0289' }], { dumbbells: { kg: { weights: [5, 10] } } })
    tapStart()
    wait(41_000)
    expect(useUI.getState().countIn?.owner.i).toBe(1)
    const input = container.querySelectorAll('.setrow input[aria-label*="Weight"]')[1]
    enter(input, String(weight), action !== 'Go now')
    vibrate.mockClear()
    if (action === 'Go now') act(() => useUI.getState().goNow())
    else wait(2000)
    expect(useUI.getState().countIn).toBeNull()
    expect(!!useUI.getState().work).toBe(weight === 5)
    expect(useUI.getState().autoSay === 'Go!').toBe(weight === 5)
    expect(entriesNow()[0].sets[1].w).toBe(weight === 5 ? 5 : 0)
    if (weight === 6) {
      expect(vibrate).not.toHaveBeenCalledWith(250)
      enter(input, '10')
      act(() => container.querySelector('.setgo:not([disabled])').click())
    }
    wait(10000)
    expect(entriesNow()[0].sets[1]).toMatchObject({ done: true, w: weight === 5 ? 5 : 10, sec: 10 })
  })

  it.each([[5, false], [6, false], [6, true]])('checks a focused load of %i before announcing a completed hold (resumed %s)', (weight, resumed) => {
    renderWorkout([{ ...plank(2), id: '0289' }], { timerFlash: true, dumbbells: { kg: { weights: [5, 10] } } })
    const flash = useUI.getState().timerFlashId
    tapStart()
    wait(8000)
    if (resumed) returnToWorkout()
    enter(container.querySelector('.setrow input[aria-label*="Weight"]'), String(weight))
    wait(2000)
    const accepted = weight === 5
    expect(entriesNow()[0].sets[0]).toMatchObject({ w: accepted ? 5 : 0, sec: 10, held: true, done: accepted })
    expect(!!useUI.getState().timer).toBe(accepted)
    expect(useUI.getState().timerFlashId - flash).toBe(accepted ? 1 : 0)
  })

  it('keeps the actual time without a success buzz when Done blurs an invalid load', () => {
    renderWorkout([{ ...plank(2), id: '0289' }], { dumbbells: { kg: { weights: [5, 10] } } })
    tapStart()
    wait(6000)
    enter(container.querySelector('.setrow input[aria-label*="Weight"]'), '6', true)
    vibrate.mockClear()
    act(() => useUI.getState().finishWorkEarly())
    expect(entriesNow()[0].sets[0]).toMatchObject({ w: 0, sec: 6, planSec: 10, held: true, done: false })
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('binds a hold restored after the workout is already on screen', () => {
    renderWorkout([plank(2)])
    const { ready, ownerSession } = useStore.getState()
    const owner = { workout: 'auto-test', idx: 0, i: 0, id: '1001', session: ownerSession() }
    act(() => useStore.setState({ ready: false }))
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() + 1000, total: 10, owner }))
    act(() => useStore.setState({ ready: true }))
    wait(1000)
    expect(doneOf()).toEqual([true, false])
    expect(useUI.getState().timer).toMatchObject({ total: REST, forIdx: 0, forSet: 0 })
    act(() => useStore.setState({ ready }))
  })

  it.each(['hold', 'resumed hold', 'count-in', 'rest', 'switch'])('an accepted insertion before a %s follows the original exercise, a duplicate leaves it alone', async phase => {
    const first = { id: '0025', target: { mode: 'reps' }, sets: [{ w: 50, r: 12, done: true }] }
    const second = plank(2)
    if (phase === 'switch') {
      second.target.side = true
      second.target.sets = 1
      second.sets[0].side = 'L'
      second.sets[1].side = 'R'
    }
    second.sets[0].done = true
    renderWorkout([first, second])
    const select = cur => act(() => useStore.getState().update(s => { s.active.cur = cur }))
    select(1)
    if (phase.endsWith('hold')) act(() => container.querySelector('.setgo:not([disabled])').click())
    else if (phase === 'count-in') act(() => useUI.getState().autoAfterHold())
    else act(() => useUI.getState().startRest(5, 1, { forSet: 0, kind: phase }))
    if (phase === 'resumed hold') returnToWorkout()
    select(0)
    const add = async id => {
      act(() => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise').click())
      const picker = useUI.getState().sheets.at(-1)
      await act(async () => { useUI.getState().closeSheet(picker.id); picker.render(() => {}).props.onPick(EXIDX[id], true) })
    }
    const clock = () => useUI.getState().work || useUI.getState().countIn || useUI.getState().timer
    const original = clock()
    expect(original).not.toBeNull()
    await add('0025')
    expect(entriesNow()).toHaveLength(2)
    expect(clock()).toBe(original)
    await add('0043')
    expect(entriesNow().map(e => e.id)).toEqual(['0025', '0043', '1001'])
    if (phase === 'rest' || phase === 'switch') {
      expect(JSON.parse(localStorage.getItem(REST_KEY))).toMatchObject({ forIdx: 2, forSet: 0, nextHold: { idx: 2, i: 1 } })
      if (phase === 'switch') expect(clock()).toMatchObject({ kind: 'switch', owner: { side: 'L' }, nextHold: { side: 'R' } })
    } else {
      expect(clock().owner).toMatchObject({ idx: 2, i: 1, id: '1001' })
      if (phase.endsWith('hold')) expect(JSON.parse(localStorage.getItem(WORK_KEY)).owner.idx).toBe(2)
    }
    wait(19_000)
    expect(doneOf(1).some(Boolean)).toBe(false)
    expect(doneOf(2)).toEqual([true, true])
    expect(entriesNow()[2].sets[1].sec).toBe(10)
  })

  it('runs the rest of the exercise after one tap: hold, rest, 3-2-1, hold', () => {
    renderWorkout([plank(3)])
    tapStart()
    expect(useUI.getState().work).toMatchObject({ auto: true, total: 10 })
    wait(10_000)
    expect(doneOf()).toEqual([true, false, false])
    expect(useUI.getState().timer).toMatchObject({ total: REST, autoNext: expect.any(String) })
    wait(REST * 1000)
    expect(useUI.getState().countIn).toMatchObject({ owner: { idx: 0, i: 1 } })
    wait(3000 + 10_000)
    expect(doneOf()).toEqual([true, true, false])
    wait(REST * 1000 + 3000 + 10_000)
    expect(doneOf()).toEqual([true, true, true])
    expect(entriesNow()[0].sets.map(s => s.sec)).toEqual([10, 10, 10])
    expect(useUI.getState().countIn).toBeNull()
  })

  it('waits for the play button with the setting off, as always', () => {
    renderWorkout([plank(2)], { autoHolds: false })
    tapStart()
    expect(useUI.getState().work.auto).toBeFalsy()
    wait(10_000 + REST * 1000)
    expect(useUI.getState().timer).toMatchObject({ ready: true })
    expect(useUI.getState().countIn).toBeNull()
  })

  it('an exercise switched on by itself runs even with the setting off', () => {
    renderWorkout([plank(2, { autoHold: true })], { autoHolds: false })
    tapStart()
    wait(10_000 + REST * 1000)
    expect(useUI.getState().countIn).not.toBeNull()
  })

  it('switches sides with the short pause, and the right side counts in by itself', () => {
    const side = { id: '1001', target: { mode: 'time', sets: 1, sec: 10, side: true, restSec: REST }, sets: [
      { sec: 10, w: 0, done: false, side: 'L' }, { sec: 10, w: 0, done: false, side: 'R' },
    ] }
    renderWorkout([side])
    tapStart()
    wait(10_000)
    expect(useUI.getState().timer).toMatchObject({ kind: 'switch', total: 10 })
    wait(10_000)
    expect(useUI.getState().countIn).toMatchObject({ owner: { i: 1 } })
    wait(13_000)
    expect(doneOf()).toEqual([true, true])
  })

  // #1854: the switch pause belongs to the set you started, so with the setting off the other
  // side still starts when it ends, right away and once.
  const sideHold = () => ({ id: '1001', target: { mode: 'time', sets: 2, sec: 10, side: true, restSec: REST }, sets: [
    { sec: 10, w: 0, done: false, side: 'L' }, { sec: 10, w: 0, done: false, side: 'R' },
    { sec: 10, w: 0, done: false, side: 'L' }, { sec: 10, w: 0, done: false, side: 'R' },
  ] })
  it.each([['switch', true], ['switch', false], ['count-in', true], ['count-in', false]])('Undo cancels the other side during %s (auto %s)', async (phase, autoHolds) => {
    const e = sideHold()
    if (phase === 'count-in' && !autoHolds) e.target.autoHold = true
    await renderCards([e], { autoHolds })
    tapStart()
    wait(10000)
    expect(useUI.getState().timer).toMatchObject({ kind: 'switch', forIdx: 0, forSet: 0, owner: { side: 'L' } })
    if (phase === 'count-in') {
      wait(10000)
      expect(useUI.getState().countIn.owner).toMatchObject({ i: 1, side: 'R' })
    }
    vibrate.mockClear()
    act(() => container.querySelector('.setrow [role=checkbox]').click())
    expect(doneOf()).toEqual([false, false, false, false])
    const withdrawn = useUI.getState()
    await act(async () => { await vi.advanceTimersByTimeAsync(25000) })
    expect(vibrate).not.toHaveBeenCalledWith(250)
    expect(doneOf()).toEqual([false, false, false, false])
    expect(withdrawn).toMatchObject({ timer: null, work: null, countIn: null })
    expect(localStorage.getItem(REST_KEY)).toBeNull()
    expect(useUI.getState()).toMatchObject({ timer: null, work: null, countIn: null })
  })

  it.each(['rest', 'different span', 'running partner'])('Undo leaves an independent %s alone', async phase => {
    const e = sideHold()
    e.sets[0].done = true
    if (phase === 'different span') e.sets[1].done = true
    await renderCards([e])
    const field = phase === 'rest' ? 'timer' : phase === 'different span' ? 'countIn' : 'work'
    if (phase === 'rest') act(() => useUI.getState().startRest(60, 0, { forSet: 0 }))
    else if (phase === 'different span') act(() => useUI.getState().autoAfterHold())
    else act(() => container.querySelector('.setgo:not([disabled])').click())
    const clock = useUI.getState()[field]
    expect(clock).toBeTruthy()
    act(() => container.querySelector('.setrow [role=checkbox]').click())
    expect(doneOf()[0]).toBe(false)
    expect(useUI.getState()[field]).toBe(clock)
  })
  it.each([['Left', false], ['Right', true]])('does not start the prior load when the %s input is refused', (side, blur) => {
    renderWorkout([{ ...sideHold(), id: '0334' }], { dumbbells: { kg: { weights: [5, 10] } } })
    const input = container.querySelector(`input[aria-label="Set 1 (${side}): Weight (kg)"]`)
    enter(input, '6', blur)
    tapStart()
    expect(useUI.getState().work).toBeNull()
    expect(entriesNow()[0].sets[0].w).toBe(0)
    enter(input, '5', blur)
    tapStart()
    expect(useUI.getState().work?.owner.i).toBe(0)
    expect(entriesNow()[0].sets.slice(0, 2).map(r => r.w)).toEqual([5, 5])
  })
  it('with the setting off, the other side starts when the switch pause ends, and the next set waits for Play', () => {
    renderWorkout([sideHold()], { autoHolds: false })
    tapStart()
    wait(10_000)
    expect(useUI.getState().timer).toMatchObject({ kind: 'switch' })
    wait(10_000)
    expect(useUI.getState().countIn).toBeNull()
    expect(useUI.getState().work).toMatchObject({ owner: { idx: 0, i: 1 } })
    wait(10_000)
    expect(doneOf()).toEqual([true, true, false, false])
    wait(REST * 1000 + 15_000)
    expect(useUI.getState().work).toBeNull()
    expect(doneOf()).toEqual([true, true, false, false])
  })

  it('skipping the switch pause starts the other side too', () => {
    renderWorkout([sideHold()], { autoHolds: false })
    tapStart()
    wait(10_000)
    act(() => useUI.getState().skipRest())
    expect(useUI.getState().work).toMatchObject({ owner: { idx: 0, i: 1 } })
  })

  it('with the setting on, the other side counts in once and is not started twice', () => {
    renderWorkout([sideHold()])
    tapStart()
    wait(20_000)
    expect(useUI.getState().countIn).toMatchObject({ owner: { i: 1 } })
    expect(useUI.getState().work).toBeNull()
    wait(3000)
    expect(useUI.getState().work).toMatchObject({ owner: { idx: 0, i: 1 }, auto: true })
    wait(10_000)
    expect(doneOf()).toEqual([true, true, false, false])
  })

  it('after Stop auto the other side waits for its play button again', () => {
    renderWorkout([sideHold()])
    tapStart()
    act(() => useUI.getState().stopAuto())
    wait(20_000)
    expect(useUI.getState().work).toBeNull()
    expect(useUI.getState().countIn).toBeNull()
    expect(doneOf()).toEqual([true, false, false, false])
  })

  it('moves on to a timed exercise after it, making it the current one, and stops at a reps one', () => {
    const lsit = { id: '1002', target: { mode: 'time', sets: 1, sec: 8, restSec: REST }, sets: [{ sec: 8, w: 0, done: false }] }
    const bench = { id: '0025', target: { mode: 'reps', sets: 1, reps: 8 }, sets: [{ w: 60, r: 8, done: false }] }
    renderWorkout([plank(1), lsit, bench])
    tapStart()
    wait(10_000 + REST * 1000)
    expect(useUI.getState().countIn).toMatchObject({ owner: { idx: 1, i: 0 } })
    expect(useStore.getState().S.active.cur).toBe(1)
    wait(3000 + 8000)
    expect(doneOf(1)).toEqual([true])
    wait(REST * 1000)
    expect(useUI.getState().countIn).toBeNull()
    expect(useUI.getState().work).toBeNull()
    expect(doneOf(2)).toEqual([false])
  })

  it('Stop auto leaves the rest of the workout as it always was', () => {
    renderWorkout([plank(3)])
    tapStart()
    wait(10_000)
    act(() => useUI.getState().stopAuto())
    expect(useStore.getState().S.active.autoHoldsOff).toBe(true)
    wait(REST * 1000)
    expect(useUI.getState().timer).toMatchObject({ ready: true })
    expect(useUI.getState().countIn).toBeNull()
  })

  it('logs a hold that ran out while the phone was locked at the time it ended, its rest started then', () => {
    renderWorkout([plank(3)])
    tapStart()
    const t0 = Date.now()
    // Locked: the clock moves on past the hold (10) and 12 s of its rest, with no tick run.
    act(() => { vi.setSystemTime(t0 + 22_000); document.dispatchEvent(new Event('visibilitychange')) })
    expect(entriesNow()[0].sets[0]).toMatchObject({ done: true, sec: 10, at: t0 + 10_000 })
    expect(useUI.getState().timer).toMatchObject({ total: REST, endsAt: t0 + 10_000 + REST * 1000 })
  })

  it('never counts in under a sheet', () => {
    renderWorkout([plank(2)])
    tapStart()
    wait(10_000)
    act(() => { useUI.getState().openSheet(() => null) })
    wait(REST * 1000 + 5000)
    expect(useUI.getState().countIn).toMatchObject({ waiting: true })
    expect(useUI.getState().work).toBeNull()
    act(() => useUI.getState().closeAll())
    wait(3000)
    expect(useUI.getState().work).not.toBeNull()
  })
})

it.each([null, 0, 5, 6, 10])('checks a timed hold with load %s against the available dumbbells', w => {
  renderWorkout([{ ...plank(1), id: '0289', sets: [{ sec: 10, w, done: false }] }], { dumbbells: { kg: { weights: [5, 10] } } })
  tapStart()
  wait(10000)
  expect(doneOf()).toEqual([w !== 6])
})
