// A group is one slot. The routine owns its plan; the profile owns achievements.
// Only the performed member is materialized into a workout.
import type { Entry, GroupContext, GroupIdentity, Routine, RoutineSlot, State, Workout } from '../types/model.ts'
import type { Exercise } from '../types/library.ts'
import { t } from './i18n-core.ts'
import { exerciseNameText } from './format.ts'
import { builtinById, exOr, isBodyweightEq, isCardio } from './exercises.ts'
import { dbLoadFor } from './dumbbells.ts'
import { policyFor, profileRule } from './progression.ts'
import { isBw, modeOf, repStep } from './history/modes.ts'
import { allRequired, canProgress, exerciseKey, massAt, originalBounds, PLAN_MAX_REPS, PLAN_MAX_SETS, repBounds, resistanceOf } from './work-evidence.ts'

type Bounds = [number, number]
type Profile = Partial<State>

export const slotBounds = (S: Profile, r: Pick<Routine, 'prog'>, slot: RoutineSlot) =>
  repBounds(slot, policyFor(slot, r, null, profileRule(S)))

export function withBounds(member: RoutineSlot, [lo, hi]: Bounds): RoutineSlot | null {
  const step = repStep(member)
  if ((member.mode ?? modeOf(member)) !== 'reps' || !Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || lo > hi || hi * step > PLAN_MAX_REPS) return null
  const { repsMin, repsMax, ...out } = member
  if (isBw(member)) return { ...out, weight: member.weight ?? 0, reps: lo * step, repsMax: hi * step }
  return { ...out, repsMin: lo * step, reps: hi * step }
}

const shared = ['sets', 'restSec', 'restOff', 'nextRestSec', 'nextRestOff', 'sg', 'sgName', 'sgGap', 'sgRest', 'sgCircuit']
const slotFields = (slot: RoutineSlot) => Object.fromEntries(shared.filter(k => slot[k] != null).map(k => [k, slot[k]]))

export function groupMembers(slot: RoutineSlot, bounds = repBounds(slot)): RoutineSlot[] {
  if (slot.members === undefined) return [slot]
  const { members, ...first } = slot
  if (!bounds || !Array.isArray(members) || members.length !== 2) return []
  const result = [first]
  for (const m of members) {
    if (!m?.id || m.members !== undefined) return []
    const cfg = withBounds(m, bounds)
    if (!cfg) return []
    result.push({ ...cfg, ...slotFields(first) })
  }
  return result
}

export function memberFields(member: RoutineSlot) {
  const out = { ...member }
  for (const key of [...shared, 'reps', 'repsMin', 'repsMax', 'members', 'group']) delete out[key]
  return out
}

export function groupSlot(slot: RoutineSlot, members: RoutineSlot[], bounds: Bounds): RoutineSlot | null {
  if (members.length !== 3 || members.some(m => !m?.id || m.members !== undefined || !withBounds(m, bounds))) return null
  const clean = members.map(memberFields)
  return { ...withBounds(clean[0]!, bounds)!, ...slotFields(slot), members: clean.slice(1) }
}

const identity = (S: Profile, members: RoutineSlot[], [lo, hi]: Bounds): GroupIdentity =>
  [members.map(m => exerciseKey(S, m.id)), lo, hi]

const stageKey = (context: GroupContext, stage: number) => JSON.stringify([context, stage])

function activeStage(S: Profile, context: GroupContext) {
  const earned = (n: number) => S.groupStages?.[stageKey(context, n)]?.earned
  return earned(3) ? 3 : earned(2) ? 2 : 1
}

export function materialize(S: Profile, r: Routine): Routine {
  if (!r?.ex?.some(slot => slot?.members)) return r
  return { ...r, ex: r.ex.map((slot, i) => {
    if (!slot.members) return slot
    const bounds = slotBounds(S, r, slot)
    const members = groupMembers(slot, bounds)
    if (!bounds || members.length !== 3) return slot
    const context: GroupContext = [
      identity(S, members, bounds), i === 0,
      members.map(m => [policyFor(m, r, 'reps', profileRule(S)), resistanceOf(m), !!m.side, dbLoadFor(S, m) === 'as']),
    ]
    const stage = activeStage(S, context)
    return { ...members[stage - 1]!, group: { context, stage } }
  }) }
}

type Issue = { kind: 'invalid' | 'duplicate' | 'reserved' | 'active'; id: string; routine?: string; plan?: string; range?: Bounds }

export function conflictMessage(issue: Issue | { kind: 'stale' }) {
  if (issue.kind === 'stale') return t('Too late, that one’s gone')
  if (issue.kind === 'active') return t('Finish the current workout first.')
  const ex = exOr(issue.id)
  const name = ex.missing ? issue.id : exerciseNameText(ex)
  if (issue.kind === 'reserved' && issue.range) {
    const message = t('{0} at {1}–{2} conflicts with {3}. Change the range or the exercise group.', name, ...issue.range, issue.routine)
    return issue.plan ? issue.plan + ' · ' + message : message
  }
  if (issue.kind === 'duplicate') return t('{0} is already in this plan.', name)
  return t('Choose three different rep exercises with a common range.')
}

// On import or sync the catalogue still contains the previous copy's customs.
export function withCustomDefaults(slot: RoutineSlot, customs: Map<string, Exercise>): RoutineSlot {
  const configured = (m: RoutineSlot) => {
    const ex = customs.get(m?.id)
    if (!ex) return m
    return { ...m, bodyweight: m.bodyweight ?? isBodyweightEq(ex), mode: m.mode ?? (isCardio(ex) ? 'cardio' : 'reps') }
  }
  return Array.isArray(slot.members) ? { ...configured(slot), members: slot.members.map(configured) } : configured(slot)
}

function validate(S: Profile, occurrences?: Entry[], prev?: Profile): Issue | null {
  const seen = new Map<string, { group?: string; routine: string }>()
  const customs = new Map((Array.isArray(S.customEx) ? S.customEx : []).filter(c => c?.id && !c.deleted).map(c => [c.id, c]))
  // Visit unchanged routines first so a conflict identifies the other plan
  // even when the edited routine is first on screen.
  const routines = [...(S.routines || [])]
  if (prev) {
    const old = new Map(prev.routines?.map(r => [r.id, JSON.stringify(r.ex)]))
    const changed = new Set(routines.filter(r => old.get(r.id) !== JSON.stringify(r.ex)))
    routines.sort((a, b) => Number(changed.has(a)) - Number(changed.has(b)))
  }
  const live = occurrences && { name: '', ex: occurrences.map(e => ({
    ...e.target, id: e.id, group: e.group, bounds: originalBounds(e) ?? repBounds({ ...e.target, id: e.id }),
  })) }
  const plans: { id?: string; prog?: string; name: string; ex: (RoutineSlot & { bounds?: Bounds | null })[] }[] = live ? [...routines, live] : routines
  for (const plan of plans) {
    const here = new Map<string, number>()
    for (const slot of plan.ex || []) {
      if (plan !== live && slot.group) return { kind: 'invalid', id: slot.id }
      const first = withCustomDefaults(slot, customs)
      const bounds = plan === live ? slot.bounds : slotBounds(S, plan, first)
      let group = slot.group?.context[0]
      if (slot.members !== undefined) {
        if (!bounds || !Array.isArray(slot.members) || slot.members.some(m => m?.group) || !Number.isInteger(slot.sets) ||
            slot.sets! < 1 || slot.sets! > PLAN_MAX_SETS || !withBounds(first, bounds)) return { kind: 'invalid', id: slot.id }
        const members = groupMembers(first, bounds)
        if (members.length !== 3) return { kind: 'invalid', id: slot.id }
        group = identity(S, members, bounds)
      }
      const ids = group ? group[0] : [exerciseKey(S, slot.id)]
      for (const id of ids) {
        if (slot.members && !builtinById(id) && !customs.has(id)) {
          return { kind: 'invalid', id }
        }
        const count = (here.get(id) || 0) + 1
        // A pure reorder introduces no new occurrence.
        if (count > 1) {
          const previous = prev?.routines?.find(r => r.id === plan.id)
          const before = previous?.ex.flatMap(s => groupMembers(s)).filter(m => exerciseKey(prev!, m.id) === id).length || 0
          if (group || count > before) return { kind: 'duplicate', id, routine: plan.name }
        }
        here.set(id, count)
      }
      if (!bounds) continue
      const key = group ? JSON.stringify(group) : undefined
      for (const id of ids) {
        const at = JSON.stringify([id, ...bounds])
        const other = seen.get(at)
        if (other && other.group !== key) return { kind: 'reserved', id, routine: other.routine, plan: plan.name, range: bounds }
        seen.set(at, { group: key, routine: plan.name })
      }
    }
  }
  return null
}

export function activeRoutines(active?: Workout | null) {
  return new Set(active && !active.editingWorkoutId ? [...(active.routineIds ?? [active.routineId]), ...(active.entries || []).map(e => e.rid)] : [])
}

export function planIssue(S: Profile, prev?: Profile) {
  if (prev?.active && !prev.active.editingWorkoutId) {
    const locked = activeRoutines(prev.active)
    const before = new Map(prev.routines?.map(r => [r.id, r]))
    const after = new Map(S.routines?.map(r => [r.id, r]))
    // Other routines remain editable. Keep their groups and first/later
    // contexts stable until the workout is finished.
    const groups = (r?: Routine) => r?.ex.flatMap((e, i) => e.members ? [[i === 0, r.prog, e]] : []) ?? []
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const protectedPart = (r?: Routine) => JSON.stringify(locked.has(id) ? r : groups(r))
      if (protectedPart(before.get(id)) !== protectedPart(after.get(id))) return { kind: 'active', id } as const
    }
  }
  return validate(S, undefined, prev)
}

export const activeIssue = (S: Profile, entries: Entry[]) => validate(S, entries)

/** Mutates only the transaction draft. Repeat delivery cannot skip a stage. */
export function awardGroups(S: State, w: Workout, now: number) {
  const awards: [string, string][] = []
  for (const e of w.entries) {
    if (!e.group || e.sessionOnly || !canProgress(w, e)) continue
    const { stage, context } = e.group
    const [ids, , max] = context[0]
    if ((stage !== 1 && stage !== 2) || ids.length !== 3 || ids[stage - 1] !== exerciseKey(S, e.id)) continue
    if (activeStage(S, context) !== stage || !allRequired(e, e.planned?.sets ?? 0, max, massAt(S, w))) continue
    S.groupStages ??= {}
    S.groupStages[stageKey(context, stage + 1)] = { earned: true, _ts: now }
    awards.push([e.id, ids[stage]!])
  }
  return awards
}
