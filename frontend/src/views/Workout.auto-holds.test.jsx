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
import { EXIDX } from '../lib/exercises.ts'
import { buildSessionEntries } from '../lib/session-start.js'
import { vibrate } from '../lib/sound.js'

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

describe('holds that start by themselves', () => {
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

  it.each(['hold', 'resumed hold', 'count-in', 'rest'])('an accepted insertion before a %s follows the original exercise, a duplicate leaves it alone', async phase => {
    const first = { id: '0025', target: { mode: 'reps' }, sets: [{ w: 50, r: 12, done: true }] }
    const second = plank(2)
    second.sets[0].done = true
    renderWorkout([first, second])
    const select = cur => act(() => useStore.getState().update(s => { s.active.cur = cur }))
    select(1)
    if (phase.endsWith('hold')) act(() => container.querySelector('.setgo:not([disabled])').click())
    else if (phase === 'count-in') act(() => useUI.getState().autoAfterHold())
    else act(() => useUI.getState().startRest(5, 1, { forSet: 0 }))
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
    if (phase === 'rest') {
      expect(JSON.parse(localStorage.getItem(REST_KEY))).toMatchObject({ forIdx: 2, forSet: 0, nextHold: { idx: 2, i: 1 } })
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
