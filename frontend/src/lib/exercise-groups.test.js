import { expect, it } from 'vitest'
import { materialize, groupMembers, planIssue, awardGroups, withBounds, activeIssue, conflictMessage } from './exercise-groups.ts'
import { changeSet, toggleLogged } from './live-logging.ts'
import { withStack } from './dumbbells.ts'
import { finishCompare } from './finish-compare.js'
import { buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { leftoversOf } from './leftovers.js'
import { localExtras, mergeStates, resetIdsOf, stampRestore, stampReplace, highestStamp } from './sync-merge.ts'

const lat = { id: '2330', prog: 'adp' }
const bw = { id: '0652', bodyweight: true }
const slot = { id: '0017', sets: 3, repsMin: 10, reps: 15, restSec: 80, prog: 'adp', members: [bw, lat] }
const routine = (id = 'tue', ex = [slot]) => ({ id, name: id, ex })
const state = () => ({ routines: [routine(), routine('fri', [{ ...slot, sets: 4, restSec: 90 }])], workouts: [] })
const active = { id: 'w', start: 1, exposureStart: 1, mass: 80, routineIds: ['tue'], d: '2026-10-01' }
const logged = (S, reps = [15, 15, 15]) => {
  const entries = buildSessionEntries(S, S.routines[0])
  entries[0].sets = reps.map(r => ({ w: 5, r, done: true, floor: 5 }))
  return buildCompletedWorkout({ ...active, entries }, { end: 10 })
}
const first = (S, r = S.routines[0]) => materialize(S, r).ex[0]

it('stores shared targets once and converts per limb exactly for any member order', () => {
  const group = { ...slot, members: [bw, { ...lat, side: true, inc: 4 }] }
  const members = groupMembers(group)
  expect(members.map(e => e.id)).toEqual(['0017', '0652', '2330'])
  expect(members[1]).toMatchObject({ reps: 10, repsMax: 15, sets: 3, restSec: 80 })
  expect(members[2]).toMatchObject({ repsMin: 20, reps: 30, inc: 4, side: true })
  expect(members[2].weight).toBeUndefined()
  expect(withBounds({ ...lat, side: true }, [1, 501])).toBeNull()
  expect(first(state()).group.stage).toBe(1)
})

it('reserves the whole ordered group at its exact range in both edit directions', () => {
  const S = state()
  expect(planIssue(S)).toBeNull()
  const single = { ...lat, repsMin: 10, reps: 15 }
  for (const other of [single, { ...slot, members: [lat, bw] }, { ...slot, members: [bw, { id: '0025' }] }]) {
    for (const routines of [[routine(), routine('x', [other])], [routine('x', [other]), routine()]]) {
      expect(planIssue({ routines })?.kind).toBe('reserved')
    }
  }
  expect(planIssue({ routines: [routine(), routine('x', [{ ...single, repsMin: 8 }])] })).toBeNull()
  expect(planIssue({ routines: [routine('x', [slot, { ...single, repsMin: 8 }])] })?.kind).toBe('duplicate')
  expect(planIssue({ routines: [routine('x', [{ ...slot, members: [lat, lat] }])] })).toBeTruthy()
  expect(planIssue({ routines: [routine('x', [{ ...slot, members: [lat, { ...bw, mode: 'time' }] }])] })).toBeTruthy()
  expect(planIssue({ routines: [routine('x', [{ ...slot, members: [] }])] })).toBeTruthy()
  for (const members of [[lat], [bw, lat, { id: '0841' }], [{ id: '2476' }, { id: '0001' }]]) {
    expect(planIssue({ routines: [routine('x', [{ ...slot, members }])] })).toBeTruthy()
  }
  const alias = { ...slot, members: [bw, { id: '2476' }] }
  expect(planIssue({ routines: [routine('x', [alias]), routine('y', [{ id: '0001', reps: 10, repsMax: 15 }])] }))
    .toMatchObject({ kind: 'reserved', id: '0001', plan: 'y', routine: 'x' })
  expect(activeIssue(S, [{ id: lat.id, target: single, sets: [] }])?.kind).toBe('reserved')
  expect(activeIssue(S, [...buildSessionEntries(S, S.routines[0]), { id: lat.id, target: { reps: 8 }, sets: [] }])?.kind).toBe('duplicate')
})

it('omits an unnamed live plan and falls back to the missing exercise ID', () => {
  const issue = activeIssue(state(), [{ id: lat.id, target: { repsMin: 10, reps: 15 }, sets: [] }])
  expect(conflictMessage(issue)).toMatch(/^Cable .*10–15 conflicts with fri\./)
  expect(conflictMessage({ ...issue, id: 'unknown-id', plan: 'Mon' })).toMatch(/^Mon · unknown-id at 10–15/)
})

it('keeps standalone pull-ups at MAX and accepts an arbitrary group order', () => {
  const single = routine('solo', [{ ...bw, sets: 3, reps: 10, repsMax: 15, prog: 'linear' }])
  const S = { routines: [single], workouts: [] }
  const entries = buildSessionEntries(S, single)
  entries[0].sets = [15, 15, 15].map(r => ({ done: true, r, w: 0 }))
  const saved = buildCompletedWorkout({ ...active, routineIds: [single.id], entries }, { end: 10 })
  S.workouts.push(saved)
  expect(awardGroups(S, saved, 11)).toEqual([])
  expect(buildSessionEntries(S, single).map(e => e.id)).toEqual(['0652'])
  S.routines = [routine('reverse', [{ ...slot, id: lat.id, members: [bw, { id: slot.id }] }])]
  expect(planIssue(S)).toBeNull()
  expect(buildSessionEntries(S, S.routines[0]).map(e => e.id)).toEqual([lat.id])
})

it('earns only the immediate successor from the saved actual stage, never by later editing or repeating a save', () => {
  const S = state()
  const w = logged(S, [18, 16, 15])
  expect(w.entries.map(e => e.id)).toEqual(['0017'])
  expect(awardGroups(S, w, 20)).toEqual([['0017', '0652']])
  expect(awardGroups(S, w, 21)).toEqual([])
  expect(S.routines.map(r => first(S, r).id)).toEqual(['0652', '0652'])
  const fri = buildSessionEntries(S, S.routines[1])
  expect(fri).toHaveLength(1)
  expect(fri[0].target).toMatchObject({ sets: 4, restSec: 90, reps: 10, repsMax: 15 })
  expect(fri[0].sets).toHaveLength(4)
  expect(fri[0].sets[0].w).toBe(0)
  S.workouts.push(w)
  expect(leftoversOf(S, '2026-10-02')).toBeNull()
  w.entries[0].sets[0].r = 1
  S.workouts = []
  const old = S.routines
  S.routines = []
  const returned = JSON.parse(JSON.stringify(S))
  returned.routines = [routine('new', [{ ...slot, sets: 5, restSec: 20 }])]
  expect(buildSessionEntries(returned, returned.routines[0])[0]).toMatchObject({ id: bw.id, target: { sets: 5, restSec: 20 } })
  S.routines = structuredClone(old)
  expect(first(S).id).toBe('0652')
  const b = logged(S)
  b.entries[0].sets.forEach(r => { r.w = 0 })
  expect(awardGroups(S, b, 30)).toEqual([['0652', '2330']])
  expect(openedLoad(S)).toBeNull()
  expect(awardGroups(S, logged(S), 40)).toEqual([])
  expect(first(S).id).toBe('2330')
  expect(first(state()).id).toBe('0017')
})

function openedLoad(S) {
  return buildSessionEntries(S, S.routines[0])[0].sets[0].w
}

it('previews bodyweight and a manual loaded opening, or the destination’s own earned work', () => {
  const S = state()
  const qualify = at => {
    const w = { ...logged(S), id: String(at), completedAt: at, start: at - 1, exposureStart: at - 1 }
    if (w.entries[0].id === bw.id) w.entries[0].sets.forEach(s => { s.w = 0 })
    S.workouts.push(w)
    expect(awardGroups(S, w, at)).toHaveLength(1)
    return w
  }
  const body = qualify(10)
  expect(finishCompare(S, body)[0].next).toEqual({ id: bw.id, w: null, r: 10, side: false, sets: 3, kind: null })
  expect(openedLoad(S)).toBe(0)
  const latDay = qualify(20)
  expect(finishCompare(S, latDay)[0].next).toMatchObject({ id: lat.id, w: null, manual: true, sets: 3, r: 15, kind: null })
  expect(openedLoad(S)).toBeNull()
  const [e] = buildSessionEntries(S, S.routines[0])
  e.sets = [{ done: true, w: 52, r: 15, workIndex: 0 }]
  S.workouts.unshift({ id: 'earlier', entries: [e], completedAt: 2 })
  const next = finishCompare(S, latDay)[0].next
  expect(next.w).toBeGreaterThan(52)
  expect(next).toMatchObject({ id: lat.id, w: openedLoad(S), kind: null })
})

it('keeps previous achievements for each position, exact range, order, policy and technical context', () => {
  const S = state()
  awardGroups(S, logged(S), 20)
  const extra = { id: '0025', reps: 10 }
  const later = routine('x', [extra, slot])
  expect(materialize(S, later).ex[1].id).toBe('0017')
  expect(first(S, routine('x', [slot, extra])).id).toBe('0652')
  S.routines = [later]
  const entries = buildSessionEntries(S, later)
  entries[1].sets = logged(state()).entries[0].sets
  awardGroups(S, { ...active, entries: [entries[1]] }, 30)
  expect(materialize(S, routine('y', [extra, { id: '0150' }, slot])).ex[2].id).toBe('0652')
  for (const patch of [{ reps: 16 }, { repsMin: 9 }, { prog: 'linear' }, { members: [lat, bw] }, { members: [bw, { id: '0841' }] }, { members: [bw, { ...lat, side: true }] }]) {
    expect(first(S, routine('z', [{ ...slot, ...patch }])).id).toBe('0017')
  }
})

it('does not pool shortfalls, mixed help, exclusion, absent ordinals or alternative exercises', () => {
  const S = state()
  for (const r of [[15,15,14], [18,15,14], [15,15]]) expect(awardGroups(S, logged(S, r), 20)).toEqual([])
  for (const patch of [{ noProg: true }, { deload: true }, { override: true }, { id: '0025' }, { group: undefined }, { sessionOnly: true }]) {
    const w = logged(S)
    Object.assign(w.entries[0], patch)
    expect(awardGroups(S, w, 20)).toEqual([])
  }
  for (const patch of [{ w: 10 }, { floor: 0 }, { done: false }, { workIndex: 4 }, { warmup: true }]) {
    const w = logged(S)
    Object.assign(w.entries[0].sets[1], patch)
    expect(awardGroups(S, w, 20)).toEqual([])
  }
  expect(first(S).id).toBe('0017')
})

it('needs only the original count and cannot add a lower achievement after a later one', () => {
  const S = state()
  const w = logged(S, [15, 15, 15, 8])
  expect(w.entries[0].planned.sets).toBe(3)
  expect(awardGroups(S, w, 20)).toEqual([['0017', '0652']])
  const [second] = Object.keys(S.groupStages)
  const next = logged(S)
  next.entries[0].sets.forEach(row => { row.w = 0 })
  expect(awardGroups(S, next, 30)).toEqual([['0652', '2330']])
  delete S.groupStages[second]
  expect(first(S).group.stage).toBe(3)
  expect(awardGroups(S, w, 40)).toEqual([])
  expect(S.groupStages[second]).toBeUndefined()
})

function perform(S, r, daysAgo, weight, reps, count) {
  const start = Date.now() - 86400000 * daysAgo
  S.active = { id: 'day-' + daysAgo, start, exposureStart: start, mass: 80, routineIds: [r.id] }
  S.active.entries = buildSessionEntries(S, r)
  const [e] = S.active.entries
  for (let i = 0; i < (count ?? e.sets.length); i++) {
    if (weight != null) expect(changeSet(S, e, i, 'w', weight)).toBe(true)
    changeSet(S, e, i, 'r', reps)
    expect(toggleLogged(S, e, i)).toBe(true)
  }
  const w = buildCompletedWorkout(S.active, { end: start + 60000 })
  S.workouts.push(w)
  S.active = null
  return w
}

it('requires the grown fourth set for floor progress but only the original three to advance the group', () => {
  const base = { id: '0017', sets: 3, repsMin: 9, reps: 10, prog: 'adp', restSec: 75 }
  const S = { routines: [routine('tue', [base])], workouts: [], stackWeights: withStack({}, base.id, [5, 10, 20]) }
  const open = () => buildSessionEntries(S, S.routines[0])[0]
  const train = reps => perform(S, S.routines[0], 4 - S.workouts.length, S.workouts.length ? null : 5, reps, 3)
  expect(train(9).entries[0].sets.map(s => [s.w, s.r, s.floor])).toEqual([[5, 9, 5], [5, 9, 5], [5, 9, 5]])
  expect(open().target).toMatchObject({ sets: 3, reps: 10, weight: 5 })
  train(10)
  expect(open().target).toMatchObject({ sets: 4, reps: 9, weight: 5 })
  const partial = train(10)
  expect(partial.entries[0]).toMatchObject({ planned: { sets: 3 }, target: { sets: 4 } })
  expect(partial.entries[0].sets.map(s => s.done)).toEqual([true, true, true, false])
  expect(open().target).toMatchObject({ sets: 4, reps: 9 })
  S.workouts.pop()
  S.routines[0].ex = [{ ...base, members: [bw, lat] }]
  expect(open()).toMatchObject({ id: '0017', planned: { sets: 3 }, target: { sets: 4 } })
  const group = train(10)
  expect(group.entries[0].sets.map(s => s.done)).toEqual([true, true, true, false])
  expect(awardGroups(S, group, group.end)).toEqual([['0017', '0652']])
  expect(awardGroups(S, group, group.end)).toEqual([])
  expect(open()).toMatchObject({ id: '0652', target: { sets: 3, reps: 9, repsMax: 10, restSec: 75 } })
})

it.each(['0017', '0652'])('keeps the planned count when a reorder returns to %s as the destination', id => {
  const assisted = { id: '0017', prog: 'adp' }
  const a = { ...assisted, repsMin: 9, reps: 10, members: [bw, lat] }
  const b = { ...bw, reps: 9, repsMax: 10, members: [assisted, lat] }
  const [before, after] = id === a.id ? [a, b] : [b, a]
  const restSec = id === a.id ? 95 : 85
  const plan = member => routine('pull', [{ ...member, sets: 3, restSec }])
  const S = { routines: [plan(before)], workouts: [], stackWeights: withStack({}, a.id, Array.from({ length: 20 }, (_, i) => 5 + i * 5)) }
  const train = (day, reps) => perform(S, S.routines[0], day, first(S).id === a.id ? 5 : null, reps, 3)
  train(4, 9)
  const previous = train(3, 10)
  expect(awardGroups(S, previous, previous.end)).toEqual([[id, after.id]])
  S.routines = [plan(after)]
  const saved = train(2, 10)
  expect(awardGroups(S, saved, saved.end)).toEqual([[after.id, id]])
  expect(finishCompare(S, saved)[0].next).toMatchObject({ id, sets: 3, r: 9, w: id === a.id ? 5 : null })
  const [entry] = buildSessionEntries(S, S.routines[0])
  expect(entry).toMatchObject({ id, group: { stage: 2 }, target: { sets: 3, restSec, reps: 9 } })
  expect(entry.sets).toHaveLength(3)
  if (id === a.id) expect(entry.openingReason.floorSets).toBe(3)
  else expect(entry.sets[0].loadReason.rule).toBe('restart')
  const next = train(1, 9)
  expect(finishCompare(S, next)[0].next).toMatchObject({ sets: 3, r: 10 })
})

it('initializes the loaded destination from its own two standalone exposures at a different range', () => {
  const S = { unit: 'kg', workouts: [], routines: [], stackWeights: withStack({}, lat.id, [40, 48, 49.5, 50, 60]) }
  const earlier = routine('before', [{ ...lat, sets: 1, repsMin: 8, reps: 12 }])
  perform(S, earlier, 4, 40, 10)
  perform(S, earlier, 3, 60, 10)
  const r = routine('tue', [{ ...slot, repsMin: 8, reps: 13 }])
  S.routines = [r]
  const assisted = perform(S, r, 2, 0, 13)
  expect(awardGroups(S, assisted, assisted.end)).toEqual([['0017', '0652']])
  const pull = perform(S, r, 1, null, 13)
  expect(awardGroups(S, pull, pull.end)).toEqual([['0652', '2330']])
  expect(finishCompare(S, pull)[0]).toMatchObject({ id: '0652', last: null, next: { id: lat.id, w: 49.5, kind: null } })
  expect(openedLoad(S)).toBe(49.5)
  expect(S.workouts.map(w => w.entries[0].id)).toEqual(['2330', '2330', '0017', '0652'])
})

it('requires one valid floor throughout, even across equipment changes or a late mass answer', () => {
  const S = state()
  const w = logged(S)
  Object.assign(w.entries[0].sets[2], { w: 0, floor: 0 })
  expect(awardGroups(S, w, 20)).toEqual([])
  for (const row of w.entries[0].sets) row.w = row.floor = 80
  expect(awardGroups(S, w, 21)).toEqual([])
  for (const row of w.entries[0].sets) row.w = row.floor = 0
  expect(awardGroups(S, w, 22)).toEqual([['0017', '0652']])
})

it('qualifies the weaker completed limb of a loaded member and uses assistance rules at stage two', () => {
  const S = state()
  S.routines = [routine('new', [{ ...lat, side: true, sets: 3, repsMin: 20, reps: 30, members: [{ id: '0017', prog: 'adp' }, bw] }])]
  const w = logged(S)
  const limb = () => ({ done: true, r: 15, w: 40 })
  w.entries[0].sets = Array.from({ length: 3 }, (_, workIndex) => ({ workIndex, sides: { L: limb(), R: limb() }, done: true }))
  w.entries[0].sets[2].sides.L.r = 18
  for (const patch of [{ done: false }, { r: 14 }, { w: 39 }]) {
    w.entries[0].sets[2].sides.R = { ...limb(), ...patch }
    expect(awardGroups(S, w, 20)).toEqual([])
  }
  w.entries[0].sets[2].sides.R = limb()
  expect(awardGroups(S, w, 20)).toEqual([['2330', '0017']])
  const second = logged(S)
  second.entries[0].sets[1].w = 10
  expect(awardGroups(S, second, 30)).toEqual([])
  second.entries[0].sets[1].w = 5
  expect(awardGroups(S, second, 30)).toEqual([['0017', '0652']])
})

it('keeps bodyweight at its earned stage on fatigue and uses standalone history at the final member', () => {
  const S = state()
  const [standalone] = buildSessionEntries(S, routine('before', [{ ...lat, sets: 1, repsMin: 10, reps: 15, inc: 2.5 }]))
  standalone.sets[0] = { workIndex: 0, w: 50, r: 15, done: true }
  S.workouts = [{ ...active, completedAt: 5, entries: [standalone] }]
  expect(awardGroups(S, S.workouts[0], 10)).toEqual([])
  expect(awardGroups(S, logged(S), 20)).toEqual([['0017', '0652']])
  for (const reps of [[18, 15, 14], [5, 16, 17]]) {
    const w = logged(S, reps)
    w.entries[0].sets.forEach(row => { row.w = 0 })
    expect(awardGroups(S, w, 30)).toEqual([])
    expect(first(S).id).toBe('0652')
  }
  const complete = logged(S)
  complete.entries[0].sets.forEach(row => { row.w = 0 })
  expect(awardGroups(S, complete, 40)).toEqual([['0652', '2330']])
  expect(openedLoad(S)).toBe(55)
  const last = logged(S)
  last.entries[0].sets.forEach(row => { row.w = 55 })
  S.workouts.push(last)
  expect(awardGroups(S, last, 50)).toEqual([])
  expect(first(S).id).toBe('2330')
  expect(openedLoad(S)).toBe(60)
})

it('unions earned keys, respects explicit backup replacement and native reset', () => {
  const S = state()
  awardGroups(S, logged(S), 20)
  const two = structuredClone(S)
  awardGroups(S, logged(S), 30)
  expect(highestStamp(S)).toBe(30)
  const higher = mergeStates({ ...two, _ts: 40 }, S)
  expect(first(higher).id).toBe('2330')
  expect(localExtras({ groupStages: S.groupStages }, null).setup).toBe(2)
  const restore = stampReplace(two, [S], 50)
  const restored = mergeStates(restore, S)
  expect(first(restored).id).toBe('0652')
  expect(localExtras({ groupStages: S.groupStages }, restored).setup).toBe(1)
  const reset = mergeStates({ ...state(), resetAt: 60, resetIds: resetIdsOf(S) }, S)
  expect(first(reset, routine()).id).toBe('0017')
})

it('reserves inherited effective ranges, including paired totals, and preserves singletons', () => {
  const grouped = { ...slot, repsMin: 13 }
  const other = { id: lat.id, sets: 1, reps: 15 }
  const S = { progDefault: 'adp', routines: [routine('a', [grouped]), routine('b', [other])] }
  expect(planIssue(S)).toMatchObject({ kind: 'reserved', range: [13, 15] })
  const paired = { ...other, side: true, reps: 30 }
  S.routines = [routine('a', [{ ...grouped, repsMin: 14 }]), routine('b', [paired])]
  expect(planIssue(S)).toMatchObject({ kind: 'reserved', range: [14, 15] })
  S.routines[1].prog = 'linear'
  expect(planIssue(S)).toBeNull()
  expect(withBounds(lat, [15, 15])).toMatchObject({ reps: 15, repsMin: 15 })
})

it('validates every remapped group identity against the proposed profile', () => {
  const s = { routines: [routine('custom', [{ ...slot, members: [bw, { id: 'new' }] }])] }
  expect(planIssue(s)).toMatchObject({ kind: 'invalid' })
  s.customEx = [{ id: 'new', n: 'Synthetic', custom: true }]
  expect(planIssue(s)).toBeNull()
  s.routines[0].ex[0].members[1].members = [bw, lat]
  expect(planIssue(s)).toMatchObject({ kind: 'invalid' })
})

it('uses proposed custom definitions to compute the exact range before they are registered', () => {
  const body = { id: 'fresh', sets: 3, reps: 10, repsMax: 15 }
  const s = { customEx: [{ id: 'fresh', eq: 'body weight', bp: 'back', custom: true }],
    routines: [routine('one', [{ ...body, members: [bw, lat] }]), routine('two', [body])] }
  expect(planIssue(s)).toMatchObject({ kind: 'reserved', range: [10, 15] })
  s.routines.pop()
  s.customEx[0].bp = 'cardio'
  expect(planIssue(s)).toMatchObject({ kind: 'invalid' })
})

it('rejects a saved projection and does not use a stale override to bypass the range', () => {
  const s = state()
  const resolved = first(s)
  s.routines.push(routine('three', [{ ...resolved, id: '0025' }]))
  expect(planIssue(s)).toMatchObject({ kind: 'invalid' })
  s.routines.pop()
  s.routines.push({ ...routine('three', [{ id: '2330', repsMin: 10, reps: 15, bounds: [6, 9] }]), live: true })
  expect(planIssue(s)).toMatchObject({ kind: 'reserved', range: [10, 15] })
})

it('only deliberate restore can bring an older achievement back over a known clear', () => {
  const S = state()
  awardGroups(S, logged(S), 10)
  const [key] = Object.keys(S.groupStages)
  const cleared = stampReplace(state(), [S], 20)
  for (const ordinary of [mergeStates(S, cleared), mergeStates(cleared, S)]) {
    expect(ordinary.groupStages[key]).toEqual({ _ts: 20 })
    expect(first(ordinary).group.stage).toBe(1)
  }
  const paired = { groupStages: { other: { _ts: 4, earned: true } } }
  for (const others of [[cleared], [paired, cleared], [cleared, paired]]) {
    const current = mergeStates(...others)
    const restored = stampRestore(mergeStates(S, current, { prefer: 'a' }), [...others, S], 30)
    expect(restored.groupStages[key]).toEqual({ earned: true, _ts: 30 })
    expect(restored.groupStages.other).toEqual(current.groupStages.other)
    const reset = { ...state(), resetAt: 40, resetIds: resetIdsOf(restored) }
    for (const m of [mergeStates(restored, cleared), mergeStates(cleared, restored)]) {
      expect(first(m).group.stage).toBe(2)
      expect(first(mergeStates(reset, m)).group.stage).toBe(1)
      expect(first(mergeStates(m, reset)).group.stage).toBe(1)
    }
  }
  expect(S.groupStages[key]._ts).toBe(10)
})

it('a restore stamps only what the backup deliberately puts back', () => {
  const backup = { groupStages: { add: { _ts: 12, earned: true } } }
  const cleared = { groupStages: { add: { _ts: 10 }, keep: { _ts: 30 } } }
  const server = { groupStages: { keep: { _ts: 15, earned: true } } }
  const result = mergeStates(backup, server, { prefer: 'a' })
  stampRestore(result, [cleared, server, backup], 40, backup)
  expect(result.groupStages).toEqual({ add: { _ts: 40, earned: true }, keep: { _ts: 15, earned: true } })
})
