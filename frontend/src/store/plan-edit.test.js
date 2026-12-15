// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { withStack } from '../lib/dumbbells.ts'
import { _setLangState } from '../lib/i18n-core.ts'
import pl from '../locales/pl.js'
import { useStore, freshState, hasData } from './useStore.js'
import { useUI, editPlan } from './useUI.js'
import { removeRoutineExercise, undoRemoveRoutineExercise } from '../views/RoutineEdit.jsx'
import { deleteRoutineWithUndo } from '../views/Plan.jsx'

const A = { id: '2330', sets: 3, reps: 12, repsMin: 8 }
const group = { id: '0017', sets: 2, reps: 12, repsMin: 8, members: [{ id: '0652' }, { id: '2330' }] }
const current = () => useStore.getState().S

beforeEach(() => {
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({ S: { ...freshState(), routines: [{ id: 'r1', name: 'A', ex: [A] }, { id: 'r2', name: 'B', ex: [] }] } })
})

it('rejects the whole conflicting change before any profile write, in either direction', () => {
  const before = current()
  expect(editPlan(s => { s.routines[1].ex.push(group); s.week = {} })).toBe(false)
  expect(current()).toBe(before)
  expect(useUI.getState().toastMsg).toMatch(/^B · .*pull.?down.*8–12 conflicts with A\./i)
  expect(editPlan(s => { s.routines[0].ex[0].repsMin = 6; s.routines[1].ex.push(group) })).toBe(true)
  const accepted = current()
  const stored = localStorage.getItem('gym_state_v1')
  expect(editPlan(s => { s.routines[0].ex[0].repsMin = 8 })).toBe(false)
  expect(useUI.getState().toastMsg).toMatch(/^A · .*8–12 conflicts with B\./)
  expect(current()).toBe(accepted)
  expect(localStorage.getItem('gym_state_v1')).toBe(stored)
  expect(current().routines[0].ex[0].repsMin).toBe(6)
  expect(undoRemoveRoutineExercise({ routineId: 'r1', i: 0, before: [A] })).toBe(false)
})

it('names both plans and the inactive exercise in Polish, and releases a removed reservation', () => {
  try {
    _setLangState('pl', pl, null, { 2330: 'Ściąganie drążka' }, false)
    expect(editPlan(s => { s.routines[1].ex.push(group) })).toBe(false)
    expect(useUI.getState().toastMsg).toMatch(/^B · Ćwiczenie Ściąganie drążka w zakresie 8–12 koliduje z planem A\./i)
    expect(editPlan(s => { s.routines[0].ex = [] })).toBe(true)
    expect(editPlan(s => { s.routines[1].ex.push(group) })).toBe(true)
  } finally { _setLangState('en', {}) }
})

it('protects only the current routine including stale callbacks, deletion and removal', () => {
  useStore.getState().update(s => { s.active = { id: 'w', routineIds: ['r1'], entries: [] } })
  const before = current()
  expect(editPlan(s => { s.routines[0].name = 'new' })).toBe(false)
  expect(deleteRoutineWithUndo('r1')).toBe(false)
  expect(removeRoutineExercise('r1', 0)).toBe(false)
  expect(current()).toBe(before)
  expect(deleteRoutineWithUndo('r2')).toBe(true)
  useStore.getState().update(s => { s.active = null })
  expect(removeRoutineExercise('r1', 0)).toBe(true)
})

it('locks group configuration across the plan during training, allowing unrelated edits', () => {
  useStore.getState().update(s => {
    s.routines[0].ex = []
    s.routines[1].ex = [group]
    s.active = { id: 'w', routineIds: ['r1'], entries: [] }
  })
  const before = current()
  for (const change of [
    s => { s.routines.push({ id: 'third', ex: [group] }) },
    s => { s.routines[1].ex[0].members.reverse() },
    s => { s.routines[1].ex[0].repsMin++ },
    s => { s.routines[1].ex[0].restSec = 100 },
    s => { s.routines[1].ex = [] },
  ]) {
    expect(editPlan(change)).toBe(false)
    expect(current()).toBe(before)
  }
  expect(deleteRoutineWithUndo('r2')).toBe(false)
  expect(editPlan(s => { s.routines[1].ex.push({ id: '0025', sets: 3, reps: 10 }) })).toBe(true)
  useStore.getState().update(s => { s.active = null })
  expect(editPlan(s => { s.routines[1].ex[0].members.reverse() })).toBe(true)
})

it('reports the other routine and leaves a replaced slot alone on stale Remove', () => {
  expect(editPlan(s => { s.routines[0].ex[0].repsMin = 6; s.routines[1].ex.push(group) })).toBe(true)
  expect(editPlan(s => { s.routines[0].ex[0].repsMin = 8 })).toBe(false)
  expect(useUI.getState().toastMsg).toContain('conflicts with B.')
  expect(editPlan(s => { s.routines[0].ex[0].id = '0025' })).toBe(true)
  expect(removeRoutineExercise('r1', 0, A)).toBe(false)
  expect(current().routines[0].ex[0].id).toBe('0025')
})

it('revalidates open recommendations from actual work on an inventory edit without touching prior facts or overrides', () => {
  const set = (w, extra) => ({ w, r: 12, ...extra })
  const entry = {
    id: A.id, target: { ...A, weight: 50 }, planned: { ...A, policy: 'adp' },
    sets: [set(50, { done: true, r: 14 }), set(55, { r: 17, repOrigin: 'manual' }), set(55, { weightOrigin: 'manual' })],
  }
  const { update } = useStore.getState()
  update(s => { s.active = { id: 'a', entries: [entry] }; s.workouts = [{ id: 'p', entries: [entry] }] })
  update(s => { s.stackWeights = withStack(s, A.id, [30, 50, 65]) })
  const after = current()
  expect(after.active.entries[0].sets.map(x => x.w)).toEqual([50, 65, 55])
  expect(after.active.entries[0].sets[1].r).toBe(17)
  expect(after.workouts[0].entries[0]).toEqual(entry)
  update(s => { s.stackWeights = withStack(s, A.id, [30, 45]) })
  expect(current().active.entries[0].sets.map(x => x.w)).toEqual([50, 45, 55])
})

it('keeps fresh defaults isolated and recognizes earned stages even after all training data is deleted', () => {
  const a = freshState(), b = freshState()
  expect(a.hideSuggestedReps).toBe(false)
  expect(a.trendMonths).toBe(3)
  a.groupStages.key = { earned: true, _ts: 1 }
  expect(hasData(a)).toBe(true)
  expect(b.groupStages).toEqual({})
  expect(hasData(b)).toBe(false)
})

it('does not carry a routine or slot Undo across a profile switch', () => {
  expect(removeRoutineExercise('r1', 0)).toBe(true)
  const undoSlot = useUI.getState().toastAction.run
  useStore.setState({ user: { id: 'different' } })
  const next = current()
  undoSlot()
  expect(current()).toBe(next)
  expect(deleteRoutineWithUndo('r2')).toBe(true)
  const undoDelete = useUI.getState().toastAction.run
  useStore.setState({ user: null })
  const restored = current()
  undoDelete()
  expect(current()).toBe(restored)
})
