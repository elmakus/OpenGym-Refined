// @vitest-environment happy-dom
// Finishing a workout while a timed hold counts down. Discard has stopped the hold since GL!59;
// Finish stopped only the rest timer, so the hold bar (app-wide, App.jsx) went on counting over
// the summary and Home, chimed at zero, and its callback then wrote into a workout that was gone.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import Workout from './views/Workout.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI, restoreWork, restoreRest, WORK_KEY, REST_KEY } from './store/useUI.js'
import { aliasSnapshot } from './lib/exercise-aliases.js'
import { setNav } from './lib/nav.js'
import { beginWorkout, discardWorkoutNow, finishWorkout, finishWorkoutNow, finishWorkoutSheet, workoutCompleteSheet } from './sheets.jsx'
import { withStack } from './lib/dumbbells.ts'
import { buildSessionEntries } from './lib/session-start.js'
import { changeSet, toggleLogged } from './lib/live-logging.ts'
import { materialize } from './lib/exercise-groups.ts'
import { exerciseNameText } from './lib/format.ts'
import { EXIDX } from './lib/exercises.ts'
import { EXDB } from './lib/exercises-data.js'

vi.mock('./lib/api.js', async original => ({ ...await original(), api: vi.fn(async () => ({})) }))

const clone = v => JSON.parse(JSON.stringify(v))
const S = () => useStore.getState().S
const mounted = []

// Mounted before the click's own act(): a render nested inside it lands only once it is over.
async function topSheet() {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  await act(async () => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
async function tapInTopSheet(text) {
  const host = await topSheet()
  const target = [...host.querySelectorAll('button,.menu-item')].find(b => b.textContent.trim() === text)
  expect(target, text).toBeTruthy()
  act(() => { target.click() })
}

function install(sets) {
  const st = clone(DEF)
  st.active = {
    id: 'fin', d: '2026-09-28', start: Date.now() - 20 * 60000, routineId: null, name: 'Core', bw: null, cur: 0,
    entries: [{ id: EXDB[0].id, target: { mode: 'reps', sets: sets.length, reps: 5, weight: 40 }, sets }]
  }
  useStore.setState({ S: st, user: null })
}

// Shaped like the row's own callback in views/Workout.jsx: it writes what was held into the set.
const holdInto = set => vi.fn(elapsed => useStore.getState().update(s => { s.active.entries[0].sets[set].sec = elapsed }))

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  localStorage.clear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], timer: null, work: null })
})
afterEach(async () => {
  // Both Cards and Finish lazy-load the current season's decoration.
  await act(() => vi.dynamicImportSettled())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setNav(() => {})
  mounted.splice(0).forEach(r => act(() => r.unmount()))
  document.body.innerHTML = ''
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  useUI.getState().stopCountIn()
  useStore.setState({ ready: false, user: null })
  vi.useRealTimers()
})

describe('finishing while a timed hold runs', () => {
  it('stops the hold, which then never calls back into the finished workout', async () => {
    install([{ w: 40, r: 5, done: true }])
    const held = holdInto(0)
    useUI.getState().startWork(45, 'Plank', held)

    act(() => finishWorkout())
    await tapInTopSheet('Finish and save')

    expect(S().active).toBeNull()
    expect(S().workouts).toHaveLength(1)
    expect(useUI.getState().work).toBeNull()
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow()
    expect(held).not.toHaveBeenCalled()
  })

  it('stops it too when the hold is the set left unchecked and Finish early is confirmed', async () => {
    install([{ w: 40, r: 5, done: true }, { w: 40, r: 5 }])
    const held = holdInto(1)
    useUI.getState().startWork(45, 'Plank', held)

    act(() => finishWorkout())
    await tapInTopSheet('Finish and save')

    expect(S().active).toBeNull()
    expect(useUI.getState().work).toBeNull()
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow()
    expect(held).not.toHaveBeenCalled()
  })
})

describe.each(['Finish', 'Discard'])('%s timer cleanup', action => {
  it.each(['work', 'rest', 'paused work', 'paused rest', 'restored work', 'restored rest', 'count-in'])('stops the %s and clears its saved clock', phase => {
    install([{ w: 40, r: 5, done: true }])
    useStore.setState({ ready: true })
    useStore.getState().update(s => {
      s.autoHolds = true
      s.active.entries.push({ id: 'plank', target: { mode: 'time' }, sets: [{ sec: 45 }] })
    })
    const ui = useUI.getState(), owner = { idx: 1, i: 0, id: 'plank' }
    const field = phase === 'count-in' ? 'countIn' : phase.endsWith('work') ? 'work' : 'timer'
    if (field === 'countIn') ui.startCountIn(owner)
    else if (field === 'work') ui.startWork(45, 'Plank', vi.fn(), owner)
    else ui.startRest(45, 0)
    expect(useUI.getState()[field]).toBeTruthy()
    if (phase.startsWith('paused')) {
      ui.pauseAuto()
      expect(useUI.getState()[field].paused).toBe(true)
    }
    if (phase.startsWith('restored')) {
      const key = field === 'work' ? WORK_KEY : REST_KEY
      const saved = localStorage.getItem(key)
      ui.stopWork()
      ui.stopRest()
      localStorage.setItem(key, saved)
      expect(field === 'work' ? restoreWork() : restoreRest()).toBe(true)
    }
    act(() => action === 'Finish' ? finishWorkoutNow() : discardWorkoutNow())
    expect(S().active).toBeNull()
    expect(useUI.getState()).toMatchObject({ work: null, timer: null, countIn: null })
    for (const key of [REST_KEY, WORK_KEY]) expect(localStorage.getItem(key)).toBeNull()
    expect(() => vi.advanceTimersByTime(60000)).not.toThrow()
    expect(S().workouts).toHaveLength(action === 'Finish' ? 1 : 0)
  })
})

// The header's Finish pill (v1.3.11): a sheet with Finish and save and Discard workout, the
// unchecked-sets warning as its subtitle, and no second question after Finish and save.
describe('the Finish sheet', () => {
  const tapItem = (host, text) => act(() => { [...host.querySelectorAll('.menu-item')].find(el => el.textContent.includes(text)).click() })

  it.each([true, false])('trains three sets on Cards and resolves Friday’s four-set stage after Finish (save %s)', async save => {
    const routine = (id, sets) => ({ id, name: id, ex: [{ id: '0017', sets, repsMin: 10, reps: 15, prog: 'adp',
      restSec: 80, members: [{ id: '0652' }, { id: '2330', prog: 'adp' }] }] })
    const routines = [routine('Tuesday', 3), routine('Friday', 4)]
    const st = { ...clone(DEF), routines, hideSuggestedReps: true, stackWeights: withStack({}, '0017', [5, 10, 15]) }
    useStore.setState({ S: st, user: null })
    vi.setSystemTime(new Date(2026, 9, 6, 10))
    act(() => beginWorkout(['Tuesday'], 80))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mounted.push(root)
    await act(async () => root.render(<MemoryRouter><Workout /></MemoryRouter>))
    const rows = () => host.querySelectorAll('.setrow')
    const type = (input, value) => act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, String(value))
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.blur()
    })
    expect(rows()).toHaveLength(3)
    expect(rows()[0].querySelector('.w input').value).toBe('')
    type(rows()[0].querySelector('.w input'), 5)
    for (const [i, r] of (save ? [15, 15, 15] : [18, 16, 15]).entries()) {
      type(rows()[i].querySelector('.r input'), r)
      act(() => rows()[i].querySelector('[role=checkbox]').click())
      expect(S().active.entries[0].sets[i]).toMatchObject({ w: 5, floor: 5, r, done: true })
    }
    expect(S().groupStages).toEqual({})
    expect(S().active.entries[0].id).toBe('0017')
    await tapInTopSheet('Finish workout')
    if (save) {
      await tapInTopSheet('Finish and save')
      expect((await topSheet()).textContent).toContain(exerciseNameText(EXIDX['0652']))
      expect(S().workouts[0].entries.map(e => e.id)).toEqual(['0017'])
    } else {
      await tapInTopSheet('Discard workout')
      await tapInTopSheet('Discard')
      expect(S().workouts).toEqual([])
    }
    expect(S().active).toBeNull()
    act(() => useUI.getState().closeAll())
    vi.setSystemTime(new Date(2026, 9, 9, 10))
    await act(async () => beginWorkout(['Friday'], 80))
    expect(S().active.entries).toHaveLength(1)
    expect(S().active.entries[0]).toMatchObject({ id: save ? '0652' : '0017', group: { stage: save ? 2 : 1 }, target: { sets: 4, restSec: 80 } })
    expect(rows()).toHaveLength(4)
    expect(S().active.entries[0].sets[0].w).toBe(save ? 0 : null)
  })

  it('all sets done: Finish workout? and a save that needs no confirm', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkoutSheet())
    const host = await topSheet()
    expect(host.querySelector('h3').textContent).toBe('Finish workout?')
    expect([...host.querySelectorAll('.menu-item .tt')].map(e => e.textContent)).toEqual(['Finish and save', 'Continue workout', 'Discard workout'])
    expect(host.querySelector('.menu-item.danger').textContent).toContain('Discard workout')
    tapItem(host, 'Finish and save')
    expect(S().active).toBeNull()
    expect(S().workouts).toHaveLength(1)
  })

  it.each(['Undo', 'correction', 'alternative'])('saves only actual work without awarding a stage after %s', async action => {
    const r = { id: 'r', name: 'R', ex: [{ id: '0017', sets: 3, repsMin: 10, reps: 15, prog: 'adp',
      members: [{ id: '0652' }, { id: '2330', prog: 'adp' }] }] }
    const st = { ...clone(DEF), routines: [r], stackWeights: withStack({}, '0017', [5, 10]) }
    useStore.setState({ S: st, user: null })
    act(() => beginWorkout(['r'], 80))
    const alternative = action === 'alternative'
    act(() => useStore.getState().update(s => {
      const entries = s.active.entries
      if (alternative) {
        const [added] = buildSessionEntries(s, { ...r, ex: [{ id: '0025', sets: 3, reps: 15 }] })
        entries.push({ ...added, rid: 'r', sessionOnly: true })
      }
      const e = entries.at(-1)
      changeSet(s, e, 0, 'w', alternative ? 40 : 5)
      for (let i = 0; i < 3; i++) {
        changeSet(s, e, i, 'r', 15)
        expect(toggleLogged(s, e, i)).toBe(true)
      }
      if (action === 'Undo') expect(toggleLogged(s, e, 0)).toBe(true)
      if (action === 'correction') expect(changeSet(s, e, 1, 'r', 14)).toBe(true)
    }))
    act(() => finishWorkout())
    await tapInTopSheet('Finish and save')
    const [w] = S().workouts
    expect(w.entries.map(e => e.id)).toEqual([alternative ? '0025' : '0017'])
    expect(w.entries[0].sets.filter(row => row.done).map(row => row.r))
      .toEqual(action === 'Undo' ? [15, 15] : alternative ? [15, 15, 15] : [15, 14, 15])
    expect(S().groupStages).toEqual({})
    expect(S().routines[0].ex).toEqual(r.ex)
    expect((await topSheet()).querySelector('[data-keep-in-routine]')).toBeNull()
  })

  it('keeps the early-finish wording and confirms discard', async () => {
    install([{ w: 40, r: 5, done: true }, { w: 40, r: 5 }, { w: 40, r: 5 }])
    act(() => finishWorkoutSheet())
    const host = await topSheet()
    expect(host.querySelector('h3').textContent).toBe('Finish early?')
    expect(host.textContent).toContain('2 sets still unchecked. Finish the workout now?')
    tapItem(host, 'Discard workout')
    expect(S().active).not.toBeNull()
    await tapInTopSheet('Discard')
    expect(S().active).toBeNull()
    expect(S().workouts).toHaveLength(0)
  })

  it('clears rest and work timers once, only after Discard is confirmed', async () => {
    install([{ w: 40, r: 5, done: true }])
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mounted.push(root)
    await act(async () => root.render(<MemoryRouter><Workout /></MemoryRouter>))
    const { stopRest, stopWork } = useUI.getState()
    const timer = { left: 30, total: 90, endsAt: Date.now() + 30_000 }
    const work = { left: 20, total: 45, endsAt: Date.now() + 20_000, label: 'Plank' }
    act(() => useUI.setState({ timer, work, stopRest: vi.fn(stopRest), stopWork: vi.fn(stopWork) }))
    try {
      act(() => host.querySelector('.whdr-finish').click())
      await tapInTopSheet('Discard workout')
      expect(useUI.getState()).toMatchObject({ timer, work })
      await tapInTopSheet('Discard')
      expect(S().active).toBeNull()
      expect(useUI.getState()).toMatchObject({ timer: null, work: null })
      expect(useUI.getState().stopRest).toHaveBeenCalledOnce()
      expect(useUI.getState().stopWork).toHaveBeenCalledOnce()
    } finally { act(() => useUI.setState({ stopRest, stopWork })) }
  })

  it('keeps work, timers and stage on a failed write, commits both exactly once on retry', async () => {
    install([])
    const r = { id: 'routine', name: 'R', ex: [{ id: '2330', sets: 2, reps: 10, repsMin: 6, prog: 'adp', members: [{ id: '0652' }, { id: '0017', prog: 'adp' }] }] }
    useStore.getState().update(s => {
      s.routines = [r]
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries[0].rid = r.id
      s.active.entries[0].sets.forEach(row => Object.assign(row, { w: 50, r: 10, done: true }))
    })
    useStore.setState({ user: { id: 'test' } })
    const backup = vi.spyOn(useStore.getState(), 'autoBackupNow')
    const before = S().active
    useUI.getState().startRest(120, 0)
    const storage = globalThis.localStorage
    let refuse = 'gym_state_v1'
    vi.stubGlobal('localStorage', {
      getItem: key => storage.getItem(key),
      setItem: (key, value) => {
        if (key === refuse) throw new DOMException('quota', 'QuotaExceededError')
        storage.setItem(key, value)
      },
      removeItem: key => storage.removeItem(key),
    })
    act(() => finishWorkout())
    const host = await topSheet()
    tapItem(host, 'Finish and save')
    expect(S().active).toBe(before)
    expect(backup).not.toHaveBeenCalled()
    expect(useUI.getState().timer.left).toBe(120)
    expect(S().workouts).toEqual([])
    expect(S().groupStages).toEqual({})
    expect(JSON.parse(storage.getItem('gym_state_v1')).active).toEqual(before)
    expect((await topSheet()).textContent).toContain('Try again')
    refuse = 'gym_state_wid'
    await tapInTopSheet('Try again')
    expect(S().active).toBeNull()
    expect(useUI.getState().timer).toBeNull()
    const stored = JSON.parse(storage.getItem('gym_state_v1'))
    expect(backup).toHaveBeenCalledOnce()
    expect(storage.getItem('gym_dirty')).toBe('1')
    expect(stored.workouts.map(w => w.entries[0].id)).toEqual(['2330'])
    expect(materialize(stored, r).ex[0].id).toBe('0652')
    expect((await topSheet()).textContent).toContain(exerciseNameText(EXIDX['0652']))
    tapItem(host, 'Finish and save')
    expect(S().workouts).toHaveLength(1)
    expect(Object.keys(S().groupStages)).toHaveLength(1)
  })

  it('displays the actual pin and next legal pin without rounding either to a different load', async () => {
    install([])
    const r = { id: 'r', ex: [{ id: '2330', sets: 1, reps: 10, repsMin: 6, prog: 'adp' }] }
    useStore.getState().update(s => {
      s.routines = [r]
      s.stackWeights = withStack(s, '2330', [12.25, 13.25])
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries[0].sets = [{ w: 12.25, r: 10, done: true }]
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 12.25 kg × 10')
    expect(summary).toContain('Next time: 13.25 kg × 10')
  })

  it('distinguishes an actual weighted zero from a bodyweight exercise under a native policy', async () => {
    install([])
    const r = { id: 'r', ex: ['0841', '0652'].map(id => ({ id, sets: 1, reps: 8, prog: 'linear' })) }
    useStore.getState().update(s => {
      s.routines = [r]
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries.forEach((e, i) => { e.sets = [{ w: 0, r: 8 + i, done: true }] })
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 0 kg × 8')
    expect(summary).toContain('Today: 9')
  })

  it('keeps the native member’s Last and trend when the next member needs its first weight', async () => {
    const routine = { id: 'pull', name: 'Pull', ex: [{ id: '0652', bodyweight: true, sets: 1, reps: 6, repsMax: 10,
      prog: 'off', members: [{ id: '2330', prog: 'adp' }, { id: '0841' }] }] }
    useStore.setState({ S: { ...clone(DEF), routines: [routine] }, user: null })
    for (const reps of [9, 10]) {
      vi.setSystemTime(new Date(2026, 9, reps, 10))
      act(() => beginWorkout(['pull'], 80))
      useStore.getState().update(s => {
        const [e] = s.active.entries
        expect(e.id).toBe('0652')
        expect(changeSet(s, e, 0, 'r', reps)).toBe(true)
        expect(toggleLogged(s, e, 0)).toBe(true)
      })
      vi.advanceTimersByTime(60000)
      act(() => finishWorkoutNow())
      if (reps === 9) act(() => useUI.getState().closeAll())
    }
    const summary = await topSheet()
    expect(summary.textContent).toContain('Today: 10')
    expect(summary.querySelector('.item .small.dim').textContent).toBe('Last time: 9')
    expect(summary.querySelector('[aria-label="Up on last time"]')).toBeTruthy()
    expect(summary.textContent).toContain('Next time: ' + exerciseNameText(EXIDX['2330']) + ' · Enter an available weight.')
    expect(summary.textContent).not.toContain('same again')
    const [next] = buildSessionEntries({ ...S(), active: { start: Date.now() + 1 } }, routine)
    expect(next).toMatchObject({ id: '2330', sets: [{ w: null }] })
  })

  it.each([
    ['0150', '2330', true], // distinct exercise redirected to the current one
    ['1066', '3359', false], // drawing of the same exercise
  ])('names only a distinct compatible source of Last (%s → %s)', async (source, id, distinct) => {
    const routine = { id: 'pull', name: 'Pull', ex: [{ id, sets: 1, repsMin: 8, reps: 12, prog: 'adp', inc: 2.5 }] }
    useStore.setState({ S: { ...clone(DEF), routines: [routine] }, user: null })
    act(() => beginWorkout(['pull'], 80))
    useStore.getState().update(s => {
      const start = s.active.start - 86400000
      const [prior] = buildSessionEntries({ ...s, active: { start } }, { ...routine, ex: [{ ...routine.ex[0], id: source }] })
      prior.sets = [{ workIndex: 0, w: 45, r: 10, done: true }]
      s.workouts = [{ id: 'prior', start, completedAt: start + 60000, entries: [prior] }]
      if (distinct) s.exMerged = { [source]: { into: id, _ts: start + 90000 } }
      const [e] = s.active.entries
      expect(changeSet(s, e, 0, 'w', 50)).toBe(true)
      expect(changeSet(s, e, 0, 'r', 12)).toBe(true)
      expect(toggleLogged(s, e, 0)).toBe(true)
    })
    vi.advanceTimersByTime(60000)
    act(() => finishWorkoutNow())
    const summary = await topSheet()
    expect(summary.textContent).toContain('Today: 50 kg × 12')
    expect(summary.textContent).toContain('Next time: 52.5 kg')
    const suffix = distinct ? ' · ' + exerciseNameText(EXIDX[source]) : ''
    expect(summary.querySelector('.item .small.dim').textContent).toBe('Last time: 45 kg × 10' + suffix)
    expect(S().workouts.map(w => w.entries[0].id)).toEqual([source, id])
    const [next] = buildSessionEntries({ ...S(), active: { start: Date.now() + 1 } }, routine)
    expect(next).toMatchObject({ id, sets: [{ w: 52.5 }] })
  })

  it.each([[0, '0 kg × 8'], [null, '8']])('preserves native Last load %s separately from today’s positive weight', async (w, label) => {
    install([])
    const routine = { id: 'r', ex: [{ id: '0841', sets: 1, reps: 8, prog: 'off' }] }
    useStore.getState().update(s => {
      s.routines = [routine]
      s.active.routineIds = [routine.id]
      s.active.entries = buildSessionEntries(s, routine)
      s.active.entries[0].sets = [{ w: 5, r: 9, done: true }]
      s.workouts = [{ id: 'prior', d: '2026-09-27', start: s.active.start - 86400000,
        entries: [{ id: '0841', sets: [{ w, r: 8, done: true }] }] }]
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 5 kg × 9')
    expect(summary).toContain('Last time: ' + label)
    expect(summary).not.toContain('Last time: ' + label + ' · ')
  })

  it('explicitly asks for a manual opening on a new loaded destination', async () => {
    install([])
    const r = { id: 'r', ex: [{ id: '0017', sets: 1, reps: 10, repsMin: 6, prog: 'adp',
      members: [{ id: '2330', prog: 'adp' }, { id: '0652' }] }] }
    useStore.getState().update(s => {
      s.routines = [r]
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries[0].sets = [{ w: 0, floor: 0, r: 10, done: true }]
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 0 kg × 10')
    expect(summary).toContain('Next time: ' + exerciseNameText(EXIDX['2330']) + ' · Enter an available weight.')
    expect(summary).not.toContain('same again')
  })

  it.each([['adp', 7], ['off', 10]])('shows actual sides including zero, and the same floor goal and count as the next Start (%s)', async (prog, goal) => {
    install([])
    const r = { id: 'r', ex: [{ id: '0017', side: true, sets: 1, reps: 20, repsMin: 12, prog }] }
    useStore.getState().update(s => {
      s.routines = [r]
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries[0].sets = [{ w: 0, r: 21, done: true, floor: 0, sides: {
        L: { w: 0, r: 11, done: true }, R: { w: 0, r: 10, done: true },
      } }]
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 0 kg × L 11, R 10')
    expect(summary).toContain('Next time: 0 kg × ' + goal + ' · per side' + (prog === 'adp' ? ' · 1 set' : ''))
    const [start] = buildSessionEntries({ ...S(), active: { start: Date.now() + 1 } }, r)
    expect(start.sets).toHaveLength(1)
    expect(start.sets[0].sides.L).toMatchObject({ w: 0, r: goal })
  })

  it.each([2, 3])('joins an already earned stage %s before issuing an award or displaying a transition', async stage => {
    install([])
    const r = { id: 'r', name: 'R', ex: [{ id: '2330', sets: 1, reps: 10, repsMin: 6, prog: 'adp',
      members: [{ id: '0652' }, { id: '0017', prog: 'adp' }] }] }
    useStore.getState().update(s => {
      s.routines = [r]
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      Object.assign(s.active.entries[0].sets[0], { w: 50, r: 10, done: true })
    })
    const other = clone(S())
    const key = JSON.stringify([other.active.entries[0].group.context, stage])
    other.groupStages[key] = { earned: true, _ts: 30 }
    localStorage.setItem('gym_state_v1', JSON.stringify(other))
    localStorage.setItem('gym_state_wid', 'already-' + stage)
    act(() => finishWorkoutNow())
    expect(S().workouts).toHaveLength(1)
    expect((await topSheet()).textContent).not.toContain('is now active')
    expect(S().groupStages).toEqual(other.groupStages)
  })

  it.each(['Finish and save', 'Discard workout'])('does not overwrite changes to the same workout saved in another tab via %s', async action => {
    install([{ w: 40, r: 5, done: true }])
    const navigate = vi.fn()
    setNav(navigate)
    useUI.getState().startRest(90, 0)
    act(() => finishWorkout())
    const other = clone(S())
    other.active.entries[0].sets[0].r = 6
    localStorage.setItem('gym_state_v1', JSON.stringify(other))
    localStorage.setItem('gym_state_wid', 'other')
    await tapInTopSheet(action)
    if (action === 'Discard workout') await tapInTopSheet('Discard')
    expect(S().workouts).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem('gym_state_v1')).active).toEqual(other.active)
    expect(S().active.id).toBe('fin')
    expect(navigate).not.toHaveBeenCalled()
    expect(localStorage.getItem('gym_watch_discarded')).toBeNull()
    expect(useUI.getState().timer.left).toBe(90)
    if (action === 'Discard workout') expect(useUI.getState().toastMsg).toContain('Your workout is still open.')
    else {
      expect((await topSheet()).textContent).toContain('Try again')
      await tapInTopSheet('Try again')
      expect(JSON.parse(localStorage.getItem('gym_state_v1')).active).toEqual(other.active)
    }
  })

  it('refuses an owner change between opening Finish and saving', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkout())
    localStorage.setItem('gym_owner', 'another')
    await tapInTopSheet('Finish and save')
    expect(S().workouts).toHaveLength(0)
    expect(S().active.id).toBe('fin')
  })

  it('continues with the same facts, and checks for completed work again on Save', async () => {
    install([{ w: 40, r: 5, done: true }])
    const before = S()
    act(() => finishWorkout())
    await tapInTopSheet('Continue workout')
    expect(S()).toBe(before)
    expect(useUI.getState().sheets).toHaveLength(0)
    act(() => finishWorkout())
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].done = false }))
    await tapInTopSheet('Finish and save')
    expect(S().active.id).toBe('fin')
    expect(S().workouts).toHaveLength(0)
  })

  it.each(['Save', 'Discard', 'retry'])('rejects %s after leaving and returning to the same profile', async choice => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkout())
    if (choice === 'Discard') await tapInTopSheet('Discard workout')
    if (choice === 'retry') {
      vi.spyOn(useStore.getState(), 'update').mockReturnValueOnce(false)
      await tapInTopSheet('Finish and save')
    }
    act(() => {
      useStore.setState({ user: { id: 'other' } })
      useStore.getState().ownerSession()
      useStore.setState({ user: null })
    })
    await tapInTopSheet(choice === 'Save' ? 'Finish and save' : choice === 'retry' ? 'Try again' : 'Discard')
    expect(S().active.id).toBe('fin')
    expect(S().workouts).toEqual([])
  })

  it.each([{ editingWorkoutId: 'fin' }, { backfill: {} }, { massPrompt: 'pending' }])('ignores the old completion prompt on %o', async patch => {
    install([{ w: 40, r: 5, done: true }])
    act(() => workoutCompleteSheet())
    act(() => useStore.setState({ S: { ...S(), active: { ...S().active, ...patch } } }))
    await tapInTopSheet('Finish workout')
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(S().active).toMatchObject(patch)
    expect(S().workouts).toEqual([])
  })

  it('closes stale summary content without navigating a new session', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkoutNow())
    const host = await topSheet(), navigate = vi.fn()
    setNav(navigate)
    const done = [...host.querySelectorAll('button')].find(b => b.textContent === 'Nice!')
    act(() => install([{ w: 50, r: 7 }]))
    act(() => done.click())
    expect(host.textContent).toBe('')
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps the timer and page after a refused Discard', () => {
    install([{ w: 40, r: 5, done: true }])
    const navigate = vi.fn()
    setNav(navigate)
    useUI.getState().startRest(90, 0)
    vi.spyOn(useStore.getState(), 'update').mockReturnValueOnce(false)
    act(() => discardWorkoutNow())
    expect(navigate).not.toHaveBeenCalled()
    expect(localStorage.getItem('gym_watch_discarded')).toBeNull()
    expect(useUI.getState().timer.left).toBe(90)
    expect(S().active.id).toBe('fin')
  })

  it.each(['already local', 'saved elsewhere', 'discarded elsewhere'])('refuses a workout %s', async state => {
    install([{ w: 40, r: 5, done: true }])
    const other = clone(S())
    if (state !== 'discarded elsewhere') other.workouts = [{ ...other.active, end: Date.now() }]
    if (state === 'already local') useStore.setState({ S: other })
    else {
      other.active = null
      localStorage.setItem('gym_state_v1', JSON.stringify(other))
      localStorage.setItem('gym_state_wid', 'competing')
    }
    const before = S()
    act(() => finishWorkoutNow())
    expect(S()).toBe(before)
    expect((await topSheet()).textContent).toContain('Try again')
  })

  it('installs unrelated joined definitions and aliases only on successful retry', async () => {
    install([{ w: 40, r: 5, done: true }])
    const other = { ...clone(S()), customEx: [{ id: 'joined', name: 'Joined', custom: true, _ts: 30 }],
      exAliases: { joined: ['Alias'] }, _ts: 30 }
    const storage = localStorage
    storage.setItem('gym_state_v1', JSON.stringify(other))
    storage.setItem('gym_state_wid', 'joined')
    vi.stubGlobal('localStorage', {
      getItem: key => storage.getItem(key), removeItem: key => storage.removeItem(key),
      setItem: (key, value) => {
        if (key === 'gym_state_v1') throw new DOMException('quota', 'QuotaExceededError')
        storage.setItem(key, value)
      },
    })
    act(() => finishWorkoutNow())
    expect(S().workouts).toHaveLength(0)
    expect(EXIDX.joined).toBeUndefined()
    expect(aliasSnapshot().joined).toBeUndefined()
    vi.unstubAllGlobals()
    await tapInTopSheet('Try again')
    expect(S().workouts).toHaveLength(1)
    expect(EXIDX.joined.name).toBe('Joined')
    expect(aliasSnapshot().joined).toEqual(['Alias'])
  })

  it('nothing checked: says so', async () => {
    install([{ w: 40, r: 5 }])
    act(() => finishWorkoutSheet())
    const host = await topSheet()
    expect(host.querySelector('h3').textContent).toBe('Nothing logged yet')
    expect([...host.querySelectorAll('.tt')].map(el => el.textContent)).toEqual(['Continue workout', 'Discard workout'])
    tapItem(host, 'Continue workout')
    finishWorkoutNow()
    expect(S().active.id).toBe('fin')
    expect(S().workouts).toHaveLength(0)
  })

  it('offers the same choices from the header and bottom before and after one actual set', async () => {
    const routine = { id: 'press', ex: [{ id: '0662', sets: 2, reps: 8, bodyweight: true }] }
    useStore.setState({ S: { ...clone(DEF), workoutView: 'cards', routines: [routine] }, user: null })
    act(() => beginWorkout(['press']))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    mounted.push(root)
    await act(async () => root.render(<MemoryRouter><Workout /></MemoryRouter>))
    for (const logged of [false, true]) {
      if (logged) act(() => host.querySelector('.setrow [role=checkbox]').click())
      const before = S().active
      for (const button of [host.querySelector('.whdr-finish'), host.querySelector('.workout-end-spacer').previousElementSibling]) {
        act(() => button.click())
        const sheet = await topSheet()
        const choices = ['Continue workout', 'Discard workout']
        if (logged) choices.unshift('Finish and save')
        expect([...sheet.querySelectorAll('.tt')].map(el => el.textContent)).toEqual(choices)
        tapItem(sheet, 'Continue workout')
        expect(S().active).toBe(before)
      }
    }
  })

  it.each([
    { w: 0, r: 6, warmup: true, done: true },
    { sec: 30, done: true },
    { sides: { L: { w: 15, r: 7, done: false }, R: { w: 15, r: 6, done: true } }, done: false },
  ])('accepts partial actual work %o', async row => {
    install([row, { w: 40, r: 5 }])
    act(() => finishWorkout())
    await tapInTopSheet('Finish and save')
    expect(S().workouts[0].entries[0].sets[0]).toEqual(row)
  })

  it('guards the completion action and stale save callbacks by workout and profile', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => workoutCompleteSheet())
    await tapInTopSheet('Finish workout')
    const host = await topSheet()
    expect(S().workouts).toHaveLength(0)
    act(() => useStore.setState({ user: { id: 'another' } }))
    tapItem(host, 'Finish and save')
    expect(S().workouts).toHaveLength(0)
    act(() => useStore.setState({ user: null, S: { ...S(), active: { ...S().active, id: 'elsewhere' } } }))
    tapItem(host, 'Finish and save')
    expect(S().active.id).toBe('elsewhere')
    expect(S().workouts).toHaveLength(0)
  })
})
