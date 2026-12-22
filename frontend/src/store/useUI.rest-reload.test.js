// @vitest-environment happy-dom
// A reload mid-rest keeps the countdown (v1.3.11): the rest is kept in localStorage (not sessionStorage, which dies with the app process) and comes
// back at boot while its end is ahead, without booking its end a second time.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({ ok: true })) }))
const { chime } = vi.hoisted(() => ({ chime: vi.fn() }))
vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime, vibrate: vi.fn(), alertBuzz: vi.fn() }))

import { api } from '../lib/api.js'
import { useUI, restoreRest, REST_KEY } from './useUI.js'
import { useStore } from './useStore.js'

const saved = () => JSON.parse(localStorage.getItem(REST_KEY) || 'null')
const pushes = () => api.mock.calls.filter(([p]) => p === '/api/push/rest-timer')

describe('the rest timer across a reload', () => {
  let original
  beforeEach(() => {
    vi.useFakeTimers()
    original = { S: useStore.getState().S, user: useStore.getState().user, ready: useStore.getState().ready }
    useStore.setState({ ready: true, S: { ...original.S, sound: true, active: { id: 'a', entries: [] } }, user: { id: 'u1' } })
    useUI.setState({ timer: null, work: null, toastMsg: '' })
    localStorage.clear()
    api.mockClear(); chime.mockClear()
  })
  afterEach(() => {
    useUI.getState().stopRest()
    useStore.setState(original)
    vi.useRealTimers()
  })

  it('tells the server which set waits, for the body of its push (Q6)', () => {
    useStore.setState({ S: { ...useStore.getState().S, unit: 'kg', active: { id: 'a', cur: 0, entries: [
      { id: 'x1', n: 'Plank', target: { mode: 'time', sec: 45 }, sets: [{ done: true }, { done: false }] }] } } })
    useUI.getState().startRest(60, 0)
    expect(JSON.parse(pushes().at(-1)[1].body)).toMatchObject({ seconds: 60, next: 'Plank, 45 s' })
  })

  it('keeps the running rest, and forgets it once it is skipped', () => {
    useUI.getState().startRest(90, 2)
    expect(saved()).toMatchObject({ total: 90, forIdx: 2, paused: false, kind: null })
    expect(saved().endsAt).toBe(useUI.getState().timer.endsAt)
    useUI.getState().pauseRest()
    expect(saved()).toMatchObject({ paused: true, left: 90 })
    useUI.getState().stopRest()
    expect(saved()).toBeNull()
  })

  it('does not invent a rung identity for a carried or manual warmup without markers', () => {
    const warmup = (w, r) => ({ w, r, done: true, phase: 'warmup', warmup: true, edited: true })
    const S = useStore.getState().S
    useStore.setState({ S: { ...S, warmupAuto: 'all', warmupRamp: [{ wp: 50, r: 8 }],
      active: { ...S.active, entries: [{ id: '2330', target: { mode: 'reps' },
        sets: [warmup(15, 7), warmup(30, 4), { w: 40, r: 10, done: false }] }] } } })
    useUI.getState().startRest(90, 0, { forSet: 1 })
    const original = saved()
    expect(original.owner.workIndex).toBeUndefined()
    expect(original.owner.wp).toBeUndefined()
    expect(original.owner.wb).toBeUndefined()
    useUI.getState().stopRest()
    localStorage.setItem(REST_KEY, JSON.stringify(original))
    expect(restoreRest()).toBe(true)
    expect(useUI.getState().timer).toMatchObject({ forSet: 1, total: 90, endsAt: original.endsAt })
  })

  it('carries an adaptive 930 seconds through the push, storage, pause and restore', () => {
    const { startRest, pauseRest, resumeRest, stopRest } = useUI.getState()
    startRest(930, 0)
    const { endsAt } = saved()
    expect(JSON.parse(pushes().at(-1)[1].body).seconds).toBe(930)
    expect(saved()).toMatchObject({ total: 930, endsAt, left: 930 })
    vi.advanceTimersByTime(8000)
    pauseRest()
    const paused = saved()
    expect(paused).toMatchObject({ paused: true, total: 930, left: 922 })
    stopRest()
    vi.advanceTimersByTime(15000)
    localStorage.setItem(REST_KEY, JSON.stringify(paused))
    expect(restoreRest()).toBe(true)
    resumeRest()
    expect(useUI.getState().timer).toMatchObject({ left: 922, total: 930, endsAt: endsAt + 15000 })
  })

  // Battery round 2: the bar's tick used to rewrite the key every second of every rest.
  it('writes the rest when it changes, not on every second of the countdown', () => {
    const setItem = vi.spyOn(localStorage, 'setItem')
    const restWrites = () => setItem.mock.calls.filter(([k]) => k === REST_KEY).length
    useUI.getState().startRest(90, 2)
    expect(restWrites()).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(useUI.getState().timer.left).toBeLessThan(90)
    expect(restWrites()).toBe(1)
    // +15 s moves the end: written; pause holds `left`: written, and a reload restores it
    useUI.getState().addRest(15)
    const afterAdd = restWrites()
    useUI.getState().pauseRest()
    expect(restWrites()).toBe(afterAdd + 1)
    expect(saved()).toMatchObject({ paused: true, left: useUI.getState().timer.left })
    // the key taken away under it (cleared storage): the next change writes it again
    useUI.getState().resumeRest()
    localStorage.removeItem(REST_KEY)
    vi.advanceTimersByTime(1000)
    expect(saved()).toMatchObject({ paused: false, endsAt: useUI.getState().timer.endsAt })
    setItem.mockRestore()
  })

  it('comes back at boot with the time left, books nothing new, and chimes once at the end', () => {
    const endsAt = Date.now() + 40_000
    localStorage.setItem(REST_KEY, JSON.stringify({ owner: { workout: 'a', session: useStore.getState().ownerSession() }, endsAt, total: 90, forIdx: 1, kind: null, paused: false, left: 50 }))
    expect(restoreRest()).toBe(true)
    expect(useUI.getState().timer).toMatchObject({ left: 40, total: 90, endsAt, forIdx: 1 })
    expect(pushes()).toEqual([])
    vi.advanceTimersByTime(41_000)
    expect(useUI.getState().timer).toMatchObject({ ready: true, left: 0 })
    expect(chime).toHaveBeenCalledTimes(1)
    expect(saved()).toBeNull()
  })

  it('a different workout at the same positions cannot inherit a switch pause', () => {
    useUI.getState().startRest(90, 0, { kind: 'switch', forSet: 1 })
    const record = saved()
    useStore.getState().update(s => { s.active.id = 'next' })
    expect(useUI.getState().timer).toBeNull()
    localStorage.setItem(REST_KEY, JSON.stringify(record))
    expect(restoreRest()).toBe(false)
    expect(saved()).toBeNull()
  })

  it('a paused rest comes back held', () => {
    localStorage.setItem(REST_KEY, JSON.stringify({ owner: { workout: 'a', session: useStore.getState().ownerSession() }, endsAt: Date.now() - 5000, total: 90, forIdx: 0, kind: null, paused: true, left: 33 }))
    expect(restoreRest()).toBe(true)
    expect(useUI.getState().timer).toMatchObject({ left: 33, total: 90, paused: true })
    vi.advanceTimersByTime(60_000)
    expect(useUI.getState().timer.left).toBe(33)
  })

  it('a rest that ended meanwhile, or one with no session running, is dropped', () => {
    localStorage.setItem(REST_KEY, JSON.stringify({ owner: { workout: 'a', session: useStore.getState().ownerSession() }, endsAt: Date.now() - 1, total: 90, forIdx: 0, paused: false, left: 3 }))
    expect(restoreRest()).toBe(false)
    expect(useUI.getState().timer).toBeNull()
    expect(saved()).toBeNull()
    useStore.setState({ S: { ...useStore.getState().S, active: null } })
    localStorage.setItem(REST_KEY, JSON.stringify({ owner: { workout: 'a', session: useStore.getState().ownerSession() }, endsAt: Date.now() + 30_000, total: 90, forIdx: 0, paused: false, left: 30 }))
    expect(restoreRest()).toBe(false)
    expect(useUI.getState().timer).toBeNull()
  })
})
