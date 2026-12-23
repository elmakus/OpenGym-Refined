// @vitest-environment happy-dom
// P2 (1.4.5 UX round): "Last time and next time" listed lifts, cardio had its own block, and a
// plank appeared nowhere. Holds now read like the rep lines: "Front Plank: 0:45, 0:45, 0:45".
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { finishWorkoutNow, holdsLine, workoutDetailSheet } from './sheets.jsx'
import { EXDB } from './lib/exercises-data.js'
import { isHold } from './lib/exercises.ts'
import { buildSessionEntries } from './lib/session-start.js'
import { buildCompletedWorkout } from './lib/finish-workout.ts'
import { finishCompare } from './lib/finish-compare.js'
import { setWeightDecimals, weightDecimals } from './lib/format.ts'
import { _setLangState } from './lib/i18n-core.ts'
import pl from './locales/pl.js'

const clone = v => JSON.parse(JSON.stringify(v))
const HOLD = EXDB.find(e => isHold(e.id) && e.bp !== 'cardio').id
const LIFT = EXDB.find(e => e.bp !== 'cardio' && e.eq === 'barbell').id
const mounted = []
async function topSheet() {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  await act(async () => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const hold = (sec, more = {}) => ({ sec, w: 0, done: true, ...more })
const cfg = { id: HOLD, sets: 3, sec: 45, weight: 0, mode: 'time', bodyweight: true }

function install(entries, { routines = [], workouts = [] } = {}) {
  const st = clone(DEF)
  Object.assign(st, { unit: 'kg', routines, workouts })
  st.active = { id: 'fin', d: '2026-11-10', start: Date.now() - 20 * 60000, routineId: routines[0]?.id || null, name: 'Core', bw: null, cur: 0, entries }
  useStore.setState({ S: st, user: null })
}
const block = host => [...host.querySelectorAll('h4')].find(h => h.textContent === 'Last time and next time')?.parentElement

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ now: new Date(2026, 10, 10, 18) })
  localStorage.clear()
  useUI.setState({ sheets: [], timer: null, work: null })
})
afterEach(() => {
  act(() => { mounted.splice(0).forEach(r => r.unmount()) })
  document.body.innerHTML = ''
  vi.useRealTimers()
})

it.each([[64, 'Down on last time'], [65, 'Same as last time'], [70, 'Up on last time'], [null, null]])(
  'Finish shows the actual assistance pins and a trend only from frozen resistance (%s kg)', async (mass, label) => {
    const cfg = { id: '0017', mode: 'reps', sets: 1, repsMin: 8, reps: 12, prog: 'adp' }
    const routine = { id: 'r1', name: 'Pull', ex: [cfg] }
    const start = Date.now() - 86400000
    const entries = buildSessionEntries({ ...clone(DEF), routines: [routine] }, routine)
    Object.assign(entries[0].sets[0], { w: 30, r: 8, done: true })
    const last = buildCompletedWorkout({ id: 'prior', d: '2026-11-09', start, exposureStart: start, mass: 70, routineId: routine.id, entries }, { end: start + 1000 })
    install([], { routines: [routine], workouts: [last] })
    useStore.getState().update(s => {
      s.active.exposureStart = s.active.start
      s.active.mass = mass
      s.active.entries = buildSessionEntries(s, routine)
      Object.assign(s.active.entries[0].sets[0], { w: 25, r: 8, done: true })
    })
    act(() => finishWorkoutNow())
    const box = block(await topSheet())
    expect(box.textContent).toContain('Today: 25 kg × 8')
    expect(box.textContent).toContain('Last time: 30 kg × 8')
    expect(box.querySelector('.item .row [aria-label]')?.getAttribute('aria-label') ?? null).toBe(label)
  })

describe('timed holds in the finish summary', () => {
  it('writes a hold line like a rep line', () => {
    expect(holdsLine([{ sec: 45, w: 0 }, { sec: 45, w: 0 }, { sec: 45, w: 0 }], 'kg')).toBe('0:45, 0:45, 0:45')
    expect(holdsLine([{ sec: 60, w: 10 }, { sec: 75, w: 10, f: true }], 'kg')).toBe('10 kg × 1:00, 1:15 F')
    expect(holdsLine([{ sec: 60, w: 10 }, { sec: 60, w: 12.5 }], 'lb')).toBe('10×1:00 · 12.5×1:00')
    expect(holdsLine([{ sec: 30, w: 0, side: 'L' }, { sec: 30, w: 0, side: 'R' }, { sec: 30, w: 0, side: 'L' }, { sec: 25, w: 0, side: 'R' }], 'kg'))
      .toBe('L 0:30, 0:30  ·  R 0:30, 0:25')
  })

  it.each([['en', 1], ['en', 2], ['pl', 1], ['pl', 2]])('keeps the per-hand timed pin from Last through the next Start (%s, %i decimals)', async (lang, decimals) => {
    const original = weightDecimals()
    const polish = lang === 'pl'
    const pin = polish ? '12,25' : '12.25'
    const lift = { id: '0289', sets: 1, dbLoad: 'each', mode: 'time', sec: 30, prog: 'time', inc: 5 }
    const routine = { id: 'r1', name: 'Timed', ex: [lift] }
    const dumbbells = { kg: { weights: [10, 12.25, 14] } }
    const start = Date.now() - 86400000
    const entries = buildSessionEntries({ ...clone(DEF), dumbbells }, routine)
    entries[0].sets[0] = hold(25, { w: 12.25 })
    const last = buildCompletedWorkout({ id: 'last', d: '2026-11-09', start, routineId: routine.id, entries }, { end: start + 25000 })
    install([], { routines: [routine], workouts: [last] })
    useStore.getState().update(s => {
      s.dumbbells = dumbbells
      s.active.entries = buildSessionEntries(s, routine)
      s.active.entries[0].sets[0].done = true
    })
    try {
      setWeightDecimals(decimals)
      _setLangState(lang, polish ? pl : {})
      act(() => finishWorkoutNow())
      const { S } = useStore.getState()
      const saved = S.workouts.at(-1)
      expect(finishCompare(S, saved)[0]).toMatchObject({
        lastHolds: [{ w: 12.25, sec: 25 }], holds: [{ w: 12.25, sec: 30 }], nextHold: { w: 12.25, sec: 35, kind: 'up' },
      })
      expect(buildSessionEntries(S, routine)[0].sets[0]).toMatchObject({ w: 12.25, sec: 35, done: false })
      const text = (await topSheet()).textContent
      expect(text).toContain((polish ? 'Dziś' : 'Today') + ': ' + pin + ' kg × 0:30')
      expect(text).toContain((polish ? 'Ostatnio' : 'Last time') + ': ' + pin + ' kg × 0:25')
      expect(text).toContain((polish ? 'Następnym razem' : 'Next time') + ': ' + pin + ' kg × 0:35')
      expect(holdsLine([{ sec: 30, w: 14 }, { sec: 15, w: 12.25 }], 'kg')).toBe('14×0:30 · ' + pin + '×0:15')
      act(() => { workoutDetailSheet(saved) })
      expect((await topSheet()).querySelector('.wd-set').textContent).toContain('0:30 · ' + pin)
    } finally {
      _setLangState('en', {})
      setWeightDecimals(original)
    }
  })

  it('a session of planks shows them, with last time and what the next session opens at', async () => {
    const routine = { id: 'r1', name: 'Core', prog: 'time', ex: [cfg] }
    const before = { id: 'w0', d: '2026-11-08', start: new Date(2026, 10, 8, 18).getTime(), end: new Date(2026, 10, 8, 18, 20).getTime(), name: 'Core', routineIds: ['r1'],
      entries: [{ id: HOLD, rid: 'r1', target: { ...cfg }, sets: [hold(45), hold(40), hold(30)] }] }
    install([{ id: HOLD, rid: 'r1', target: { ...cfg }, sets: [hold(45), hold(45), hold(45)] }], { routines: [routine], workouts: [before] })
    act(() => finishWorkoutNow())
    const host = await topSheet()
    const box = block(host)
    expect(box, 'the block is there for a holds-only session').toBeTruthy()
    const lines = [...box.querySelectorAll('.item .small')].map(n => n.textContent)
    expect(lines[0]).toBe('Today: 0:45, 0:45, 0:45')
    expect(lines[1]).toBe('Last time: 0:45, 0:40, 0:30')
    expect(lines[2]).toMatch(/^Next time: 0:\d\d · step up$/)
    expect(box.querySelector('[aria-label="Up on last time"]')).toBeTruthy()
  })

  it.each([true, false])('labels right-only work without inventing a comparison (prior pair %s)', async prior => {
    const target = { id: '0189', side: true, reps: 16, sets: 1 }
    const side = (r, done = true) => ({ w: 15, r, done })
    const before = { id: 'before', d: '2026-11-08', start: Date.now() - 2 * 86400000,
      entries: [{ id: target.id, target, sets: [{ ...side(16), sides: { L: side(8), R: side(8) } }] }] }
    install([{ id: target.id, target, sets: [{ ...side(7, false), sides: { L: side(8, false), R: side(7) } }] }],
      { workouts: prior ? [before] : [] })
    act(() => finishWorkoutNow())
    const box = block(await topSheet())
    expect(box.querySelector('.small').textContent).toMatch(/Today: .*15 kg × .*R 7/)
    expect(box.textContent.includes('First time')).toBe(!prior)
    expect(box.querySelectorAll('.item .small')).toHaveLength(1)
    expect(box.querySelector('.item [aria-label]')).toBeNull()
  })

  it('a first plank without a routine: today only, marked First time', async () => {
    install([{ id: HOLD, target: { ...cfg }, sets: [hold(45), hold(45)] }])
    act(() => finishWorkoutNow())
    const box = block(await topSheet())
    expect([...box.querySelectorAll('.item .small')].map(n => n.textContent)).toEqual(['Today: 0:45, 0:45'])
    expect(box.textContent).toContain('First time')
  })

  it('per side and mixed: sides are named, and reps and holds of one exercise share its row', async () => {
    install([
      { id: HOLD, target: { ...cfg, side: true, sets: 1 }, sets: [hold(30, { side: 'L' }), hold(25, { side: 'R' })] },
      { id: LIFT, target: { id: LIFT, sets: 3, reps: 5, weight: 60, mode: 'reps' }, sets: [{ w: 60, r: 5, done: true }, { w: 60, r: 5, done: true }, hold(20, { w: 60 })] },
    ])
    act(() => finishWorkoutNow())
    const rows = [...block(await topSheet()).querySelectorAll('.item')].map(n => n.querySelector('.small').textContent)
    expect(rows).toEqual(['Today: L 0:30  ·  R 0:25', 'Today: 60 kg × 5, 5  ·  60 kg × 0:20'])
  })

  it('History detail names the side of a per-side hold too', async () => {
    const w = { id: 'w1', d: '2026-11-08', start: new Date(2026, 10, 8, 18).getTime(), end: new Date(2026, 10, 8, 18, 20).getTime(), name: 'Core', vol: 0, prs: [], routineIds: [],
      entries: [{ id: HOLD, target: { ...cfg, side: true, sets: 1 }, sets: [hold(30, { side: 'L' }), hold(25, { side: 'R' })] }] }
    const st = clone(DEF)
    Object.assign(st, { unit: 'kg', routines: [], workouts: [w], active: null })
    useStore.setState({ S: st, user: null })
    act(() => { workoutDetailSheet(w) })
    const sets = [...(await topSheet()).querySelectorAll('.wd-set')].map(n => n.textContent)
    expect(sets).toEqual(['L 0:30', 'R 0:25'])
  })
})
