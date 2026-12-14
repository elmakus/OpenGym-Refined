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
import { useUI } from './store/useUI.js'
import { beginWorkout, finishWorkout, finishWorkoutNow, finishWorkoutSheet, workoutCompleteSheet } from './sheets.jsx'
import { withStack } from './lib/dumbbells.ts'
import { buildSessionEntries } from './lib/session-start.js'
import { changeSet, toggleLogged } from './lib/live-logging.ts'
import { materialize } from './lib/exercise-groups.ts'
import { exerciseNameText } from './lib/format.ts'
import { EXIDX } from './lib/exercises.ts'
import { EXDB } from './lib/exercises-data.js'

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
  mounted.splice(0).forEach(r => act(() => r.unmount()))
  document.body.innerHTML = ''
  useUI.getState().stopWork()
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
    expect([...host.querySelectorAll('.menu-item .tt')].map(e => e.textContent)).toEqual(['Finish and save', 'Discard workout'])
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
      s.stackWeights = withStack(s, '2330', [12.125, 13.25])
      s.active.routineIds = [r.id]
      s.active.exposureStart = s.active.start
      s.active.entries = buildSessionEntries(s, r)
      s.active.entries[0].sets = [{ w: 12.125, r: 10, done: true }]
    })
    act(() => finishWorkoutNow())
    const summary = (await topSheet()).textContent
    expect(summary).toContain('Today: 12.125 kg × 10')
    expect(summary).toContain('Next time: 13.25 kg × 10')
  })

  it('shows actual sides including zero, and the same floor goal and count as the next Start', async () => {
    install([])
    const r = { id: 'r', ex: [{ id: '0017', side: true, sets: 1, reps: 20, repsMin: 12, prog: 'adp' }] }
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
    expect(summary).toContain('Next time: 0 kg × 7 · per side · 1 set')
    const [start] = buildSessionEntries({ ...S(), active: { start: Date.now() + 1 } }, r)
    expect(start.sets).toHaveLength(1)
    expect(start.sets[0].sides.L).toMatchObject({ w: 0, r: 7 })
  })

  it('does not overwrite changes to the same workout saved in another tab', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkout())
    const other = clone(S())
    other.active.entries[0].sets[0].r = 6
    localStorage.setItem('gym_state_v1', JSON.stringify(other))
    localStorage.setItem('gym_state_wid', 'other')
    await tapInTopSheet('Finish and save')
    expect(S().workouts).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem('gym_state_v1')).active).toEqual(other.active)
    expect((await topSheet()).textContent).toContain('Try again')
  })

  it('refuses an owner change between opening Finish and saving', async () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkout())
    localStorage.setItem('gym_owner', 'another')
    await tapInTopSheet('Finish and save')
    expect(S().workouts).toHaveLength(0)
    expect(S().active.id).toBe('fin')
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
