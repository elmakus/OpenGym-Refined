// One question, on the phone and in the app. Only the user's explicit
// decision can save or discard the workout.
import { MOBILE } from './mobile.js'
import { t } from './i18n-core.ts'
import { withoutAlarmPrompt } from './exact-alarm.js'
import {
  decideForgotten, readForgottenPrefs, readForgottenState, writeForgottenState, keepGoingPatch, leaveGymOn,
} from './forgotten-workout.js'

export const ASK_NOTIFICATION_ID = 3100
export const LEFT_NOTIFICATION_ID = 3001   // posted by the native gym reminder (GymReminder.java, GymReminderPlugin.swift)
export const ASK_ACTIONS = 'og-forgotten'
export const LEFT_ACTIONS = 'og-left'
const CHECK_MS = 30 * 1000

let deps = null
let timer = null
let shown = null         // the current card, owner and sheet handle
let planned = null       // the notification planned last ("wid|at", '' for none, null: not known, as at launch)
let planning = Promise.resolve()

// Handed out inside an object: a Capacitor plugin proxy answers `then` with a native call that
// never settles, so a promise resolved with the bare proxy hangs (#42, the Coach's hang).
// `deps.notifications`: the tests' stand-in.
const ln = async () => {
  if (!MOBILE) return null
  if (deps?.notifications) return { L: deps.notifications }
  try { return { L: (await import('@capacitor/local-notifications')).LocalNotifications } } catch { return null }
}

/** The texts, in the app's language (also handed to the native gym reminder for its notification). */
export function forgottenCopy(prefs = readForgottenPrefs()) {
  return {
    askTitle: t('Still training?'),
    askBody: t('No set for {0} minutes. Your workout is still open.', prefs.askMin),
    leftTitle: t('Looks like you left the gym'),
    leftBody: t('Finish workout?'),
    keep: t('Keep going'),
    finish: t('Finish'),
    finishNow: t('Finish now'),
    discard: t('Discard'),
  }
}

let actionsRegistered = false
async function registerActions(L) {
  if (actionsRegistered || !L?.registerActionTypes) return
  const c = forgottenCopy()
  try {
    await L.registerActionTypes({ types: [
      // Both answers open the app to handle the choice.
      { id: ASK_ACTIONS, actions: [{ id: 'keep', title: c.keep, foreground: true }, { id: 'finish', title: c.finish, foreground: true }] },
      { id: LEFT_ACTIONS, actions: [{ id: 'finish', title: c.finishNow, foreground: true }, { id: 'keep', title: c.keep, foreground: true }] },
    ] })
    actionsRegistered = true
  } catch { /* an older shell: the notification still opens the app */ }
}

/**
 * The notification for "Still training?", planned for `at`; or none (`at` 0). Never asks for permission.
 * One at a time, in order: a set and the watch's Finish right after it must not let the set's
 * schedule land after the finish's cancel (the question then came 45 minutes after the finish).
 */
function planNotification(wid, at) {
  planning = planning.then(() => planNow(wid, at), () => planNow(wid, at))
  return planning
}
async function planNow(wid, at) {
  const key = wid && at ? wid + '|' + at : ''
  if (key === planned) return
  const L = (await ln())?.L
  if (!L) return
  planned = key
  try {
    await L.cancel({ notifications: [{ id: ASK_NOTIFICATION_ID }] })   // a failed cancel leaves planned unknown, so the next look tries again
    if (!key) { writeForgottenState(wid, { notifyAt: 0 }); return }
    if ((await L.checkPermissions()).display !== 'granted') { writeForgottenState(wid, { notifyAt: 0 }); return }
    await registerActions(L)
    const c = forgottenCopy()
    const list = await withoutAlarmPrompt(L, [{
      id: ASK_NOTIFICATION_ID, title: c.askTitle, body: c.askBody,
      schedule: { at: new Date(at), allowWhileIdle: true },
      actionTypeId: ASK_ACTIONS, extra: { forgotten: wid },
    }])
    // Planned for a workout that has ended since (the watch's start, sets and finish read in one go
    // as the page woke): its finish found nothing planned to take back, so this one must not go out.
    if (!running(wid)) { planned = ''; return }
    await L.schedule({ notifications: list })
    // Went out at `at` unless the workout moves on before: then this is planned again, later.
    writeForgottenState(wid, { notifyAt: at })
  } catch {
    planned = null  // retry on the next look
  }
}

/** The rest and hold counting down now (a paused or finished one is not). */
const counting = ui => [ui.timer && !ui.timer.ready && !ui.timer.paused && ui.timer, ui.work && !ui.work.paused && ui.work].filter(Boolean)

/** When the question counts as asked: shown here, or its notification gone out. */
function askedAtOf(st, now) {
  if (st.askedAt) return st.askedAt
  return st.notifyAt && st.notifyAt <= now ? st.notifyAt : 0
}

function running(wid) {
  const store = deps?.useStore.getState(), A = store?.S?.active
  if (!A || (wid && wid !== A.id) || A.editingWorkoutId || A.backfill ||
      store.tourSandbox || !store.ownerSession()) return null
  return A
}

// A mass question blocks reminder choices, but the idle clock still runs.
function interruptible(wid) {
  const A = running(wid)
  return A?.massPrompt === 'pending' ? null : A
}

function decision(A, st, now) {
  const prefs = readForgottenPrefs()
  // A long hold pushes the reminder past its end. Overtime still counts as active.
  const runs = counting(deps.useUI.getState())
  const busyUntil = Math.max(0, ...runs.map(r => Number(r.endsAt) || 0))
  return decideForgotten({
    A, now, prefs, leaveGym: leaveGymOn(prefs, deps.gymOn()), leftAt: st.leftAt, askedAt: askedAtOf(st, now),
    snoozeAt: st.snoozeAt, activeAt: Math.max(Number(A.reopenedAt) || 0, busyUntil), resting: runs.length > 0 && busyUntil <= now,
  })
}

/** One look at the running workout. Exported for the tests. */
export function checkForgotten(now = Date.now()) {
  if (!deps) return null
  const A = running()
  if (!A) { hide(); if (planned !== '') planNotification(null, 0); return null }
  const d = decision(A, readForgottenState(A.id), now)
  if (d.state === 'ask' || d.state === 'left') {
    if (A.massPrompt === 'pending') { hide(); return null }
    if (d.askNow) writeForgottenState(A.id, { askedAt: now })
    show(A.id, d)
    return d
  }
  hide()
  planNotification(A.id, d.state === 'active' && d.askAt ? d.askAt : 0)
  return d
}

function show(wid, d) {
  const owner = deps.useStore.getState().ownerSession()
  if (shown?.wid === wid && shown.state === d.state && shown.owner === owner) return
  hide()
  const prompt = { wid, state: d.state, owner }
  const choose = action => () => {
    if (shown !== prompt || owner !== deps.useStore.getState().ownerSession() ||
        deps.useUI.getState().sheets.at(-1)?.id !== prompt.handle.id || checkForgotten()?.state !== d.state) return
    action(wid)
  }
  prompt.handle = deps.openPrompt({
    state: d.state, copy: forgottenCopy(),
    onKeep: choose(id => keepGoing(Date.now(), id)), onFinish: choose(finishFromPrompt),
    onDiscard: choose(id => answer(id, deps.discard)),
  })
  shown = prompt
}
function hide() {
  if (!shown) return
  try { shown.handle?.close?.() } catch { /* gone already */ }
  shown = null
}

/** "Keep going", from the card, the notification or a watch (`at`: when it was tapped). */
export function keepGoing(at = Date.now(), wid) {
  const A = interruptible(wid)
  if (!A) return
  writeForgottenState(A.id, keepGoingPatch(at))
  hide()
  deps.noteUse?.(A.id, at)
  checkForgotten()
}

// Opening a menu answers the reminder even if the user then continues.
function answer(wid, action) {
  const A = interruptible(wid)
  if (!A) return
  hide()
  writeForgottenState(A.id, keepGoingPatch())
  action?.()
}

const finishFromPrompt = wid => answer(wid, deps.finish)

/**
 * The native gym reminder saw the phone leave a gym at `at`; `answer`: what was tapped on its
 * notification ('finish', 'keep'), if the app was opened from one of its buttons.
 */
export function noteLeftGym(at, answer = '') {
  const A = interruptible()
  if (!A || !(at > 0)) return
  const st = readForgottenState(A.id)
  if (at < st.leftAt || decision(A, { ...st, leftAt: at }, Date.now()).state !== 'left') return
  if (at > st.leftAt) writeForgottenState(A.id, { leftAt: at })
  if (answer === 'finish') { finishFromPrompt(A.id); return }
  if (answer === 'keep') { keepGoing(Date.now(), A.id); return }
  checkForgotten()
}

/**
 * Starts looking after forgotten workouts. `opts`: finish(opts?), discard(), openPrompt(props)
 * returning { id, close }, gymOn() (the gym reminder set up here), noteUse(wid) for the watches,
 * readLeft() → the native side's last gym leave { at } or null, onLeft(cb) → stop.
 */
export function startForgotten({ useStore, useUI, ...rest }) {
  if (!MOBILE) return () => {}
  deps = { useStore, useUI, gymOn: () => false, ...rest }
  let lastId = useStore.getState().S?.active?.id || null
  const tick = () => {
    clearTimeout(timer)
    const run = !!useStore.getState().S?.active
    if (run) timer = setTimeout(() => { checkForgotten(); tick() }, CHECK_MS)
  }
  const readLeft = async action => {
    const A = interruptible(), owner = useStore.getState().ownerSession()
    if (!A) return
    try {
      const r = await deps.readLeft?.()
      if (!gone && r?.at && owner === useStore.getState().ownerSession() && running(A.id)) noteLeftGym(Number(r.at), action || r.answer)
    } catch { /* no gym reminder here */ }
  }
  const offStore = useStore.subscribe((s, prev) => {
    if (shown && shown.owner !== useStore.getState().ownerSession()) hide()
    if (s.S === prev.S) return
    const id = s.S?.active?.id || null
    // Another workout (or none): this one's question and leave are not its business.
    if (id !== lastId) { lastId = id; hide(); if (!id) writeForgottenState(null) }
    // Something changed in the workout (a set): the planned question moves, a shown card goes.
    if (id && s.S.active !== prev.S?.active) checkForgotten()
    else if (!id) checkForgotten()
    tick()
  })
  // A rest or hold started, ended or moved (not its every tick): the question moves with it.
  const runKey = u => JSON.stringify(counting(u).map(r => r.endsAt || 0))
  const offUI = useUI.subscribe((u, prev) => { if (runKey(u) !== runKey(prev)) checkForgotten() })
  const onVisible = () => { if (document.visibilityState === 'visible') { readLeft(); checkForgotten(); tick() } }
  document.addEventListener('visibilitychange', onVisible)
  let offLeft = () => {}
  try { offLeft = deps.onLeft?.((at, answer) => noteLeftGym(at, answer)) || (() => {}) } catch { /* none */ }
  // The notification's buttons (and a tap on it, which just opens the app on the card).
  let handle = null
  let gone = false
  ln().then(x => x?.L && Promise.resolve(x.L.addListener('localNotificationActionPerformed', e => {
    const n = e?.notification
    if (gone) return
    if (n?.id === LEFT_NOTIFICATION_ID) { readLeft(e.actionId); return }
    const wid = n?.extra?.forgotten
    if (n?.id !== ASK_NOTIFICATION_ID || !wid) return
    if (e.actionId === 'keep') keepGoing(Date.now(), wid)
    else if (e.actionId === 'finish') finishFromPrompt(wid)
    else checkForgotten()
  })).then(h => { if (gone) h?.remove?.(); else handle = h })).catch(() => {})
  readLeft()
  checkForgotten()
  tick()
  return () => {
    gone = true
    clearTimeout(timer)
    offStore(); offLeft(); offUI()
    document.removeEventListener('visibilitychange', onVisible)
    try { handle?.remove?.() } catch { /* gone */ }
    hide()
    deps = null
  }
}

/** For the tests. */
export function _resetForgottenPhone() { deps = null; shown = null; planned = null; planning = Promise.resolve(); actionsRegistered = false; clearTimeout(timer) }
