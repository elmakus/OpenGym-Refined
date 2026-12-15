// @vitest-environment happy-dom
// The phone's side of Forgotten workouts (lib/forgotten-phone.js): the card, unanswered prompts, Keep going, a gym leave from the native side and its notification's answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ln = vi.hoisted(() => ({ scheduled: [], pending: [], cancelled: 0, listeners: {}, granted: true, types: null }))
vi.mock('./mobile.js', () => ({ MOBILE: true }))
const fakeNotifications = {
    checkPermissions: async () => ({ display: ln.granted ? 'granted' : 'denied' }),
    schedule: async ({ notifications }) => { ln.scheduled.push(...notifications); ln.pending = [...notifications] },
    cancel: async () => { ln.cancelled++; ln.pending = [] },
    registerActionTypes: async ({ types }) => { ln.types = types },
    addListener: async (name, fn) => { ln.listeners[name] = fn; return { remove () {} } },
}

import { startForgotten, checkForgotten, keepGoing, noteLeftGym, _resetForgottenPhone, forgottenCopy } from './forgotten-phone.js'
import { readForgottenState, writeForgottenPrefs, FORGOTTEN_STATE_KEY } from './forgotten-workout.js'

const MIN = 60000
const T0 = Date.UTC(2026, 10, 7, 17, 0)
const last = T0 + 11 * MIN
const flush = () => new Promise(r => setTimeout(r, 0))

function makeStores (active) {
  let S = { restSec: 90, active }, owner = {}
  const subs = new Set()
  const useStore = {
    getState: () => ({ S, tourSandbox: false, ownerSession: () => owner }),
    handover () { owner = {}; this.set({ ...S }) },
    subscribe: fn => { subs.add(fn); return () => subs.delete(fn) },
    set (next) { const prev = { S }; S = next; for (const f of subs) f({ S }, prev) },
  }
  let ui = { timer: null, work: null, sheets: [] }
  const uiSubs = new Set()
  const useUI = {
    getState: () => ui,
    subscribe: fn => { uiSubs.add(fn); return () => uiSubs.delete(fn) },
    setState (patch) { const prev = ui; ui = { ...ui, ...patch }; for (const f of uiSubs) f(ui, prev) },
  }
  return { useStore, useUI }
}
const workout = () => ({ id: 'w1', start: T0, entries: [{ id: 'bench', target: { restSec: 120 }, sets: [
  { w: 60, r: 8, done: true, at: T0 + 5 * MIN }, { w: 60, r: 8, done: true, at: last }, { w: 60, r: 8 },
] }] })

let stop = () => {}
beforeEach(() => { localStorage.clear(); ln.scheduled = []; ln.pending = []; ln.cancelled = 0; ln.listeners = {}; ln.granted = true; vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { stop(); _resetForgottenPhone(); vi.useRealTimers() })

function start (A = workout(), readLeft = async () => null) {
  const st = makeStores(A)
  const calls = { finish: [], prompts: [], closed: 0, discard: 0, used: [], deadlines: [] }
  stop = startForgotten({
    ...st,
    finish: o => calls.finish.push(o),
    discard: () => { calls.discard++ },
    openPrompt: p => {
      const id = calls.prompts.push(p)
      st.useUI.setState({ sheets: [{ id }] })
      return { id, close: () => { calls.closed++; st.useUI.setState({ sheets: [] }) } }
    },
    gymOn: () => true,
    noteUse: (wid, at) => calls.used.push([wid, at]),
    readLeft,
    onLeft: () => () => {},
    notifications: fakeNotifications,
    sessionDeadline: d => calls.deadlines.push(d),
  })
  return { st, calls }
}

describe('forgotten workouts on the phone', () => {
  it('ignores reminder choices while a mass answer is pending', () => {
    vi.setSystemTime(last + 50 * MIN)
    const { calls } = start({ ...workout(), massPrompt: 'pending' })
    checkForgotten()
    noteLeftGym(last + MIN, 'finish')
    keepGoing()
    expect(calls.prompts).toEqual([])
    expect(calls.finish).toEqual([])
    expect(calls.used).toEqual([])
  })

  it.each(['keep', 'finish'])('retains a future reminder while mass is pending but never consumes %s', async actionId => {
    vi.setSystemTime(last + MIN)
    const active = { ...workout(), massPrompt: 'pending' }
    const { st, calls } = start(active)
    await flush()
    expect(ln.pending).toHaveLength(1)
    expect(ln.pending[0].schedule.at.getTime()).toBe(last + 45 * MIN)
    st.useUI.setState({ timer: { endsAt: last + 3 * MIN } })
    await flush()
    expect(ln.pending[0].schedule.at.getTime()).toBe(last + 48 * MIN)
    vi.setSystemTime(last + 50 * MIN)
    st.useUI.setState({ timer: null })
    ln.listeners.localNotificationActionPerformed({ actionId, notification: ln.pending[0] })
    expect(calls).toMatchObject({ prompts: [], finish: [], used: [], discard: 0 })
    expect(readForgottenState('w1')).toMatchObject({ snoozeAt: 0, askedAt: 0 })
    st.useStore.set({ active: { ...active, massPrompt: 'answered' } })
    expect(calls.prompts).toHaveLength(1)
    expect(calls.finish).toEqual([])
    expect(calls.used).toEqual([])
    calls.prompts[0][actionId === 'keep' ? 'onKeep' : 'onFinish']()
    expect(calls.finish).toHaveLength(actionId === 'finish' ? 1 : 0)
    expect(calls.used).toHaveLength(actionId === 'keep' ? 1 : 0)
    expect(st.useStore.getState().S.active.entries).toEqual(workout().entries)
  })

  it('plans the notification for when the question is due, with its buttons', async () => {
    vi.setSystemTime(last + MIN)
    start()
    await vi.waitFor(() => expect(ln.scheduled).toHaveLength(1))
    expect(ln.scheduled[0].schedule.at.getTime()).toBe(last + 45 * MIN)
    expect(ln.scheduled[0].actionTypeId).toBe('og-forgotten')
    expect(ln.types.map(x => x.id)).toEqual(['og-forgotten', 'og-left'])
    expect(readForgottenState('w1').notifyAt).toBe(last + 45 * MIN)
    // Android 14 without "Alarms & reminders": inexact, so the plugin opens no settings screen (QA66).
    expect(ln.scheduled[0].isExactNotification).toBe(false)
  })

  it('moves the reminder after a new set without scheduling an automatic finish', async () => {
    vi.setSystemTime(last + MIN)
    const { st, calls } = start()
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 45 * MIN))
    // A set logged moves the question.
    const A = { ...workout(), name: 'Push' }; A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
    st.useStore.set({ ...st.useStore.getState().S, active: A })
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 50 * MIN))
    // The workout over: no deadline left.
    st.useStore.set({ ...st.useStore.getState().S, active: null })
    await vi.waitFor(() => expect(ln.pending).toEqual([]))
    expect(calls.deadlines).toEqual([])
  })

  it('an older plan that ends late leaves the newer reminder in place', async () => {
    vi.setSystemTime(last + MIN)
    const { st, calls } = start()
    await vi.waitFor(() => expect(ln.scheduled.at(-1)?.extra.forgotten).toBe('w1'))
    const cancel = fakeNotifications.cancel
    let release = null
    fakeNotifications.cancel = () => new Promise(r => { release = r })
    try {
      st.useStore.set({ ...st.useStore.getState().S, active: null })   // its plan waits on the cancel
      await vi.waitFor(() => expect(release).not.toBeNull())
      fakeNotifications.cancel = cancel
      st.useStore.set({ ...st.useStore.getState().S, active: { ...workout(), id: 'w2' } })
      // Plans run one at a time, in order: the newer one waits for the older, then has the last word.
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.scheduled.at(-1)?.extra.forgotten).toBe('w1')
      release()
      await vi.waitFor(() => expect(ln.scheduled.at(-1)?.extra.forgotten).toBe('w2'))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.scheduled.at(-1)?.extra.forgotten).toBe('w2')
    } finally { fakeNotifications.cancel = cancel }
  })

  it('a long hold pushes the question past its end, then returns it to the last set', async () => {
    vi.setSystemTime(last + 40 * MIN)
    const { st, calls } = start()
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 45 * MIN))
    const endsAt = last + 55 * MIN   // a 15-minute hold, 40 minutes after the last set
    st.useUI.setState({ work: { left: 900, total: 900, endsAt } })
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(endsAt + 45 * MIN))
    expect(ln.scheduled.at(-1).schedule.at.getTime()).toBe(endsAt + 45 * MIN)
    // Its every tick changes nothing.
    const n = ln.scheduled.length
    st.useUI.setState({ work: { left: 899, total: 900, endsAt } })
    await flush()
    expect(ln.scheduled.length).toBe(n)
    st.useUI.setState({ work: null })
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 45 * MIN))
  })

  it('a hold past its end (overtime) is still going on: no question, no deadline', async () => {
    vi.setSystemTime(last + 40 * MIN)
    const { st, calls } = start()
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 45 * MIN))
    st.useUI.setState({ work: { left: -60, total: 60, endsAt: last + 39 * MIN, overtime: true } })
    await vi.waitFor(() => expect(ln.pending).toEqual([]))
    expect(calls.deadlines).toEqual([])
  })

  it('an older plan that finishes late does not put back its older notification', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.schedule
    let release
    const gate = new Promise(r => { release = r })
    let first = true
    fakeNotifications.schedule = async o => { if (first) { first = false; await gate } return real(o) }
    try {
      const { st, calls } = start()
      await vi.waitFor(() => expect(first).toBe(false))
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      release()
      await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 50 * MIN))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 50 * MIN)
      expect(readForgottenState('w1').notifyAt).toBe(last + 50 * MIN)
    } finally { fakeNotifications.schedule = real }
  })

  // Both plans use the one notification id: an older plan that schedules last would put back its earlier time.
  it('an older plan that waits on the permission check is followed by the newer one, which stays', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.checkPermissions
    let release
    const gate = new Promise(r => { release = r })
    let first = true
    fakeNotifications.checkPermissions = async () => { if (first) { first = false; await gate } return real() }
    try {
      const { st } = start()
      await vi.waitFor(() => expect(first).toBe(false))
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      release()
      // In order: the older time first, then the newer one replaces it (one id, so one is pending).
      await vi.waitFor(() => expect(ln.scheduled).toHaveLength(2))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.scheduled.map(n => n.schedule.at.getTime())).toEqual([last + 45 * MIN, last + 50 * MIN])
      expect(ln.pending.map(n => n.schedule.at.getTime())).toEqual([last + 50 * MIN])
    } finally { fakeNotifications.checkPermissions = real }
  })

  it('a plan that fails after the old notification was cancelled leaves nothing scheduled', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.schedule
    try {
      const { st, calls } = start()
      await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 45 * MIN))
      fakeNotifications.schedule = async () => { throw new Error('refused') }
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      await vi.waitFor(() => expect(ln.pending).toEqual([]))
      expect(calls.deadlines).toEqual([])
    } finally { fakeNotifications.schedule = real }
  })

  it('no notification planned (no permission): no deadline, a workout nobody was asked about is not ended', async () => {
    vi.setSystemTime(last + MIN)
    ln.granted = false
    const { calls } = start()
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
    expect(calls.deadlines).toEqual([])
    expect(ln.scheduled).toEqual([])
  })

  it('asks on screen and keeps the workout when nobody answers', () => {
    vi.setSystemTime(last + 45 * MIN)
    ln.granted = false
    const { calls } = start()
    expect(calls.prompts.at(-1).state).toBe('ask')
    expect(readForgottenState('w1').askedAt).toBe(last + 45 * MIN)
    vi.setSystemTime(last + 50 * MIN)
    checkForgotten()
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
    expect(calls.prompts).toHaveLength(1)
    expect(calls.closed).toBe(0)
  })

  it('a notification that went out counts as asked and waking hours later only prompts', () => {
    vi.setSystemTime(last + MIN)
    localStorage.setItem(FORGOTTEN_STATE_KEY, JSON.stringify({ wid: 'w1', notifyAt: last + 45 * MIN }))
    vi.setSystemTime(last + 3 * 3600e3)
    const { calls } = start()
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
    expect(calls.prompts).toHaveLength(1)
  })

  it('Keep going: the card goes, idle counts from then, the watches hear the phone was used', () => {
    vi.setSystemTime(last + 46 * MIN)
    ln.granted = false
    const { calls } = start()
    expect(calls.prompts).toHaveLength(1)
    keepGoing()
    expect(calls.used).toEqual([['w1', last + 46 * MIN]])
    expect(readForgottenState('w1').snoozeAt).toBe(last + 46 * MIN)
    vi.setSystemTime(last + 60 * MIN)
    expect(checkForgotten().state).toBe('active')
    expect(calls.finish).toEqual([])
  })

  it('leaving the gym asks at once; the notification button opens Finish', () => {
    vi.setSystemTime(last + 3 * MIN)
    const { calls } = start()
    noteLeftGym(last + 2 * MIN)
    expect(calls.prompts.at(-1).state).toBe('left')
    expect(calls.prompts.at(-1)).not.toHaveProperty('deadline')
    expect(checkForgotten(last + 10 * 3600e3).state).toBe('left')
    expect(calls.finish).toEqual([])
    noteLeftGym(last + 2 * MIN, 'finish')
    expect(calls.finish).toEqual([undefined])
  })

  it('a leave from before the workout or before Keep going is old news', () => {
    vi.setSystemTime(last + 3 * MIN)
    const { calls } = start()
    noteLeftGym(T0 - MIN)
    expect(calls.prompts).toHaveLength(0)
  })

  it('with the gym switch off a leave changes nothing', () => {
    writeForgottenPrefs({ leaveGym: false })
    vi.setSystemTime(last + 3 * MIN)
    const { calls } = start()
    noteLeftGym(last + 2 * MIN)
    expect(calls.prompts).toHaveLength(0)
  })

  it('a set logged moves the question and takes the card away', () => {
    vi.setSystemTime(last + 46 * MIN)
    ln.granted = false
    const { st, calls } = start()
    expect(calls.prompts).toHaveLength(1)
    const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 46 * MIN }
    st.useStore.set({ ...st.useStore.getState().S, active: A })
    expect(calls.closed).toBeGreaterThan(0)
    expect(checkForgotten().state).toBe('active')
  })

  it('the notification buttons: Keep going snoozes, Finish opens the menu, other notifications are not ours', async () => {
    vi.setSystemTime(last + 46 * MIN)
    const { calls } = start()
    await vi.waitFor(() => expect(ln.listeners.localNotificationActionPerformed).toBeTruthy())
    const tap = ln.listeners.localNotificationActionPerformed
    tap({ actionId: 'finish', notification: { id: 3000 } })
    expect(calls.finish).toEqual([])
    tap({ actionId: 'keep', notification: { id: 3100, extra: { forgotten: 'w1' } } })
    expect(readForgottenState('w1').snoozeAt).toBeGreaterThanOrEqual(last + 46 * MIN)
    tap({ actionId: 'finish', notification: { id: 3100, extra: { forgotten: 'w1' } } })
    expect(calls.finish).toEqual([undefined])
  })

  it('ignores stale reminder buttons, and no answer opens Finish more than once', async () => {
    vi.setSystemTime(last + 46 * MIN)
    const { st, calls } = start()
    await vi.waitFor(() => expect(ln.listeners.localNotificationActionPerformed).toBeTruthy())
    const tap = ln.listeners.localNotificationActionPerformed
    const button = { actionId: 'finish', notification: { id: 3100, extra: { forgotten: 'w1' } } }
    tap(button)
    expect(calls.finish).toHaveLength(1)
    expect(st.useStore.getState().S.active).toEqual(workout())
    expect(checkForgotten().state).toBe('active')
    st.useStore.set({ active: { ...workout(), id: 'w2' } })
    tap(button)
    expect(calls.finish).toHaveLength(1)
    expect(calls.discard).toBe(0)
  })

  it.each(['onKeep', 'onFinish'])('the current card resolves once through %s and leaves the performed work intact', choice => {
    vi.setSystemTime(last + 46 * MIN)
    const { st, calls } = start()
    const prompt = calls.prompts[0]
    prompt[choice]()
    prompt[choice]()
    expect(calls.used.length).toBe(choice === 'onKeep' ? 1 : 0)
    expect(calls.finish.length).toBe(choice === 'onFinish' ? 1 : 0)
    expect(st.useStore.getState().S.active).toEqual(workout())
    expect(calls.closed).toBe(1)
  })

  it('accepts only the current in-app prompt, even on the same workout', () => {
    vi.setSystemTime(last + 46 * MIN)
    const { st, calls } = start()
    const idle = calls.prompts[0]
    noteLeftGym(Date.now())
    const left = calls.prompts.at(-1)
    expect(left.state).toBe('left')
    idle.onFinish()
    idle.onKeep()
    expect(calls.finish).toEqual([])
    expect(calls.used).toEqual([])
    expect(st.useUI.getState().sheets).toHaveLength(1)
    left.onDiscard()
    left.onDiscard()
    left.onFinish()
    expect(calls.discard).toBe(1)
    expect(calls.finish).toEqual([])
    expect(st.useUI.getState().sheets).toEqual([])
  })

  it.each(['dismissed', 'other profile', 'editor', 'past', 'logging', 'pending mass'])('ignores a delayed prompt after %s', reason => {
    vi.setSystemTime(last + 46 * MIN)
    const { st, calls } = start()
    const prompt = calls.prompts[0]
    if (reason === 'dismissed') st.useUI.setState({ sheets: [] })
    else if (reason === 'other profile') st.useStore.handover()
    else {
      const A = workout()
      if (reason === 'editor') A.editingWorkoutId = A.id
      if (reason === 'past') A.backfill = {}
      if (reason === 'logging') A.entries[0].sets[2] = { r: 9, w: 60, done: true, at: Date.now() }
      if (reason === 'pending mass') A.massPrompt = 'pending'
      st.useStore.set({ active: A })
    }
    prompt.onFinish()
    prompt.onKeep()
    prompt.onDiscard()
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
    expect(calls.used).toEqual([])
    expect(readForgottenState('w1').snoozeAt).toBe(0)
  })

  it.each(['later set', 'disabled', 'paused', 'running clock', 'keep going', 'editor'])('validates a delayed gym answer against %s', reason => {
    vi.setSystemTime(last + 4 * MIN)
    const { st, calls } = start()
    const at = last + MIN
    noteLeftGym(at)
    const prompt = calls.prompts[0]
    const A = workout()
    if (reason === 'later set') A.entries[0].sets[2] = { done: true, at: last + 3 * MIN }
    if (reason === 'disabled') writeForgottenPrefs({ leaveGym: false })
    if (reason === 'paused') A.pausedAt = last + 2 * MIN
    if (reason === 'running clock') st.useUI.setState({ timer: { endsAt: Date.now() + MIN } })
    if (reason === 'keep going') keepGoing()
    if (reason === 'editor') A.editingWorkoutId = A.id
    st.useStore.set({ active: A })
    noteLeftGym(at, 'finish')
    noteLeftGym(at, 'keep')
    expect(calls.finish).toEqual([])
    expect(calls.used).toHaveLength(reason === 'keep going' ? 1 : 0)
    prompt.onFinish()
    expect(calls.finish).toEqual([])
  })

  it.each(['other profile', 'other workout', 'stopped'])('drops an asynchronous gym answer after %s', async change => {
    vi.setSystemTime(last + 3 * MIN)
    let resolve
    const { st, calls } = start(workout(), () => new Promise(done => { resolve = done }))
    if (change === 'other profile') st.useStore.handover()
    if (change === 'other workout') st.useStore.set({ active: { ...workout(), id: 'w2' } })
    if (change === 'stopped') stop()
    resolve({ at: last + MIN, answer: 'finish' })
    await flush()
    expect(calls.finish).toEqual([])
  })

  it('requires the idle notification id and workout, and reads a gym action from its current leave', async () => {
    vi.setSystemTime(last + 5 * MIN)
    const { calls } = start(workout(), async () => ({ at: last + MIN }))
    await vi.waitFor(() => expect(ln.listeners.localNotificationActionPerformed).toBeTruthy())
    const tap = ln.listeners.localNotificationActionPerformed
    for (const notification of [{ id: 3100 }, { id: 3100, extra: { forgotten: 'w2' } }, { id: 888, extra: { forgotten: 'w1' } }]) {
      tap({ actionId: 'finish', notification })
    }
    expect(calls.finish).toEqual([])
    tap({ actionId: 'finish', notification: { id: 3001, extra: { forgotten: true } } })
    await flush()
    expect(calls.finish).toHaveLength(1)
    tap({ actionId: 'finish', notification: { id: 3001, extra: { forgotten: true } } })
    await flush()
    expect(calls.finish).toHaveLength(1)
  })

  it('the words name the minutes chosen', () => {
    const c = forgottenCopy({ askMin: 60, graceMin: 10 })
    expect(c.askBody).toContain('60')
    expect(c.askBody).not.toContain('10')
    expect(c.leftBody).not.toContain('10')
    expect(c.askBody + c.leftBody).not.toContain('by itself')
  })

  // The watch's last set and its Finish land back to back: the notification is not left planned
  // for a workout already saved (the 45-minute "Still training?" after a finish).
  it('a set and the finish right after it leave no notification planned', async () => {
    vi.setSystemTime(last + MIN)
    const { st } = start()
    await vi.waitFor(() => expect(ln.pending).toHaveLength(1))
    const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + MIN }
    st.useStore.set({ ...st.useStore.getState().S, active: A })
    st.useStore.set({ ...st.useStore.getState().S, active: null })
    for (let i = 0; i < 20; i++) await flush()
    expect(ln.pending).toEqual([])
  })

  // Reported 2026-11-16 (#1280): started on the watch, finished on the watch with the phone open,
  // and "Still training?" still came. A finish that lands before the workout's own plan has run
  // must not leave that plan to schedule a question for a workout already saved.
  it('a workout finished before its plan ran leaves no notification planned', async () => {
    vi.setSystemTime(last + MIN)
    const { st } = start(null)
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
    st.useStore.set({ ...st.useStore.getState().S, active: workout() })
    st.useStore.set({ ...st.useStore.getState().S, active: null })
    for (let i = 0; i < 20; i++) await flush()
    expect(ln.pending).toEqual([])
  })

  it('no workout at launch: a notification the last run left planned is taken back', async () => {
    start(null)
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
  })

  it('a cancel that fails is tried again on the next look', async () => {
    const cancel = fakeNotifications.cancel
    fakeNotifications.cancel = async () => { ln.cancelled++; throw new Error('busy') }
    try {
      start(null)
      await vi.waitFor(() => expect(ln.cancelled).toBe(1))
      fakeNotifications.cancel = cancel
      for (let i = 0; i < 5; i++) await flush()
      checkForgotten()
      await vi.waitFor(() => expect(ln.cancelled).toBe(2))
    } finally { fakeNotifications.cancel = cancel }
  })
})
