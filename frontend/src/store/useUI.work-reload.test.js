// @vitest-environment happy-dom
// A reload or the app being killed mid-hold (a timed set, a plank) used to drop the bar and the
// seconds with it. The hold is kept with the set it belongs to, carries on after the reload, and
// one that ended while the app was away is written to its set as held to the end.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({ ok: true })) }))
vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn() }))

import { useUI, restoreWork, WORK_KEY } from './useUI.js'
import { useStore } from './useStore.js'

const saved = () => JSON.parse(localStorage.getItem(WORK_KEY) || 'null')
const plankSet = () => useStore.getState().S.active.entries[1].sets[0]
let owner

let original
beforeEach(() => {
  vi.useFakeTimers()
  original = useStore.getState().S
  useStore.setState({ ready: true, S: { ...original, sound: true, active: { id: 'a', entries: [
    { id: 'squat', sets: [{ w: 100, r: 5 }] },
    { id: 'plank', target: { mode: 'time' }, sets: [{ sec: 45 }, { sec: 45 }] },
  ] } } })
  useUI.setState({ timer: null, work: null })
  localStorage.clear()
  owner = { idx: 1, i: 0, id: 'plank', workout: 'a', session: useStore.getState().ownerSession() }
})
afterEach(() => {
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  useStore.setState({ S: original, user: null, ready: false })
  vi.useRealTimers()
})

describe('a hold across a reload', () => {
  it('is kept with its set while it runs, and forgotten once it ends', () => {
    const done = vi.fn()
    useUI.getState().startWork(45, 'Plank', done, owner)
    expect(saved()).toMatchObject({ total: 45, label: 'Plank', owner })
    useUI.getState().finishWorkEarly()
    expect(done).toHaveBeenCalled()
    expect(saved()).toBeNull()
  })

  it('a hold without an owner is not kept', () => {
    useUI.getState().startWork(45, 'Plank', vi.fn())
    expect(saved()).toBeNull()
  })

  it('carries on after the reload, and the time lands on its set even before the screen is back', () => {
    const endsAt = Date.now() + 42_000
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt, total: 45, label: 'Plank', overtime: false, owner }))
    expect(restoreWork()).toBe(true)
    expect(useUI.getState().work).toMatchObject({ left: 42, total: 45, label: 'Plank', owner })
    vi.advanceTimersByTime(43_000)
    expect(useUI.getState().work).toBeNull()
    expect(plankSet()).toMatchObject({ sec: 45, done: true })
    expect(saved()).toBeNull()
  })

  it('the workout screen binds its own handler again, and Done goes to it', () => {
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() + 40_000, total: 45, label: 'Plank', overtime: false, owner }))
    restoreWork()
    const handler = vi.fn()
    useUI.getState().bindWork(wk => { expect(wk.owner).toEqual(owner); return handler })
    vi.advanceTimersByTime(10_000)
    useUI.getState().finishWorkEarly()
    expect(handler).toHaveBeenCalledWith(15, { endedAt: Date.now() })
    expect(plankSet().done).toBeUndefined()   // the screen's handler ticks it, not the fallback
  })

  it('one that ended while the app was away is written as held to the end', () => {
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() - 5_000, total: 45, label: 'Plank', overtime: false, owner }))
    expect(restoreWork()).toBe(true)
    expect(useUI.getState().work).toBeNull()
    expect(plankSet()).toMatchObject({ sec: 45, done: true, at: Date.now() - 5_000, plannedRest: original.restSec })
    expect(saved()).toBeNull()
  })

  it('keeps elapsed seconds without completing a second side with a load no longer available', () => {
    useStore.getState().update(s => {
      s.dumbbells = { kg: { weights: [5, 8] } }
      s.active.entries[1] = { id: '0289', target: { mode: 'time', side: true }, sets: [
        { sec: 45, side: 'L', w: 10, done: true }, { sec: 45, side: 'R', w: 10 },
      ] }
    }, false)
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() - 5000, total: 32, owner: { ...owner, i: 1, id: '0289', side: 'R' } }))
    expect(restoreWork()).toBe(true)
    const [first, other] = useStore.getState().S.active.entries[1].sets
    expect(first).toMatchObject({ sec: 45, w: 10, done: true })
    expect(other).toMatchObject({ sec: 32, w: 10 })
    expect(other.done).toBeFalsy()
    expect(other.at).toBeUndefined()
  })

  it('is dropped when its set is gone or already ticked', () => {
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() + 30_000, total: 45, label: 'Plank', overtime: false, owner: { ...owner, idx: 0 } }))
    expect(restoreWork()).toBe(false)
    expect(useUI.getState().work).toBeNull()
    expect(saved()).toBeNull()
    useStore.getState().update(s => { s.active.entries[1].sets[0].done = true }, false)
    localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() + 30_000, total: 45, label: 'Plank', overtime: false, owner }))
    expect(restoreWork()).toBe(false)
  })
})

it.each([null, 0, 5, 6, 10])('checks the restored timed load %s before the screen binds', w => {
  useStore.getState().update(s => {
    s.dumbbells = { kg: { weights: [5, 10] } }
    s.active.entries[1] = { id: '0289', target: { mode: 'time' }, sets: [{ sec: 45, w, weightOrigin: 'manual' }] }
  }, false)
  expect(plankSet().w).toBe(w)
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() - 5000, total: 32, owner: { ...owner, id: '0289' } }))
  expect(restoreWork()).toBe(true)
  expect(plankSet().sec).toBe(32)
  expect(!!plankSet().done).toBe(w !== 6)
})

it.each(['workout', 'account', 'server', 'side'])('rejects a persisted hold with a different %s', what => {
  if (what === 'workout') owner.workout = 'old'
  if (what === 'account') owner.session = { ...owner.session, uid: 'other' }
  if (what === 'server') owner.session = { ...owner.session, server: 'https://other.invalid' }
  if (what === 'side') owner.side = 'R'
  useStore.setState({ ready: true })
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() - 2000, total: 32, owner }))
  expect(restoreWork()).toBe(false)
  expect(saved()).toBeNull()
  expect(plankSet()).toEqual({ sec: 45 })
})

it('waits for the native copy before checking the restored row, even for the same guest', () => {
  const { S } = useStore.getState()
  useStore.setState({ S: { ...S, active: null }, ready: false })
  const endsAt = Date.now() + 2000
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt, total: 32, owner }))
  expect(restoreWork()).toBe(false)
  expect(saved()).not.toBeNull()
  useStore.setState({ S, ready: true })
  expect(useUI.getState().work).toMatchObject({ total: 32, left: 2 })
  vi.advanceTimersByTime(3000)
  expect(plankSet()).toMatchObject({ sec: 32, at: endsAt, done: true })
})

it('waits for ownership during startup and then records the original expiry exactly once', () => {
  useStore.setState({ ready: false })
  const endsAt = Date.now() - 2400
  owner.session = { ...owner.session, uid: 'test' }
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt, total: 32, owner }))
  expect(restoreWork()).toBe(false)
  expect(saved()).not.toBeNull()
  expect(plankSet()).toEqual({ sec: 45 })
  useStore.setState({ user: { id: 'test' }, ready: true })
  expect(plankSet()).toMatchObject({ done: true, sec: 32, held: true, at: endsAt })
  expect(saved()).toBeNull()
  expect(useUI.getState().timer).toBeNull()
  expect(restoreWork()).toBe(false)
})

it('keeps ineligible elapsed evidence when an earlier row was undone before pre-bind expiry', () => {
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() - 2000, total: 32, owner: { ...owner, i: 1 } }))
  expect(restoreWork()).toBe(true)
  const row = useStore.getState().S.active.entries[1].sets[1]
  expect(row).toMatchObject({ sec: 32, held: true, planSec: 32 })
  expect(row.done).toBeFalsy()
  expect(row.at).toBeUndefined()
})

it('does not announce a refused completion before the screen rebinds', () => {
  useStore.getState().update(s => { s.timerFlash = true })
  const flash = useUI.getState().timerFlashId
  localStorage.setItem(WORK_KEY, JSON.stringify({ endsAt: Date.now() + 1000, total: 32, owner: { ...owner, i: 1 } }))
  expect(restoreWork()).toBe(true)
  vi.advanceTimersByTime(1000)
  expect(useStore.getState().S.active.entries[1].sets[1]).toMatchObject({ sec: 32, held: true, planSec: 32 })
  expect(useUI.getState().timerFlashId).toBe(flash)
})

it('drops a running callback before an identical exercise in a different workout can receive it', () => {
  const done = vi.fn()
  useUI.getState().startWork(45, 'Plank', done, owner)
  vi.advanceTimersByTime(5_000)
  useStore.getState().update(s => { s.active.id = 'next' })
  useUI.getState().finishWorkEarly()
  expect(done).not.toHaveBeenCalled()
  expect(plankSet()).toEqual({ sec: 45 })
  expect(saved()).toBeNull()
})

it('a paused hold survives recreation and excludes paused seconds', () => {
  useUI.getState().startWork(45, 'Plank', null, owner)
  vi.advanceTimersByTime(12_000)
  useUI.getState().pauseWork()
  const record = saved()
  useUI.getState().stopWork()
  vi.advanceTimersByTime(90_000)
  localStorage.setItem(WORK_KEY, JSON.stringify(record))
  expect(restoreWork()).toBe(true)
  expect(useUI.getState().work).toMatchObject({ left: 33, paused: true, owner })
  useUI.getState().resumeWork()
  vi.advanceTimersByTime(20_000)
  useUI.getState().finishWorkEarly()
  expect(plankSet()).toMatchObject({ done: true, sec: 32, at: Date.now(), held: true })
})
