// The finish summary's "last time / next time" (#324): one line per lift, today against the
// previous session of the same exercise, and what the next session will open at. "Next" has no
// rule of its own: it is buildPlannedEntry, the same call Start makes, run on the state right
// after this workout was saved, so the summary cannot promise a number the next session won't.
import { isWarmupRow, isFailureSet, isSideSet, dropsOf } from './workout-model.ts'
import { buildPlannedEntry } from './session-start.js'
import { canonicalExId } from './exercises.ts'
import { actual, canProgress, compatible, helps, indexedWork, meaningOf, massAt, unweighted } from './work-evidence.ts'
import { effectiveLoad } from './nuzzo.ts'
import { adpHistory, adpResults } from './adp.ts'
import { materialize } from './exercise-groups.ts'
import { workoutAt, modeOf, burstRepsOf, entryRoutineId } from './history.ts'
import { setBandsOf } from './bands.js'

const workSets = entry => (Array.isArray(entry?.sets) ? entry.sets : [])
  .filter(s => s && s.done && !isWarmupRow(s) && Number(s.r) > 0)
  // `f`: taken to failure, so the summary can mark it; written only when true.
  // `bands`: the colours of a band set, so "Today" says "12 × Red" as History does (QA 1.4.5).
  // `rt` and `drops`: a rest-pause set's reps as its label writes them ("8+4+2+1+1") and a drop
  // set's drops, so "Today" reads special sets as the set labels do, not as "60 kg × 16" (QA 1.4.7).
  .map(s => {
    const r = Math.round(Number(s.r))
    const rt = burstRepsOf(s, entry.target)
    const drops = dropsOf(s).filter(d => Number(d?.r) > 0).map(d => ({ w: Number(d.w) || 0, r: Math.round(Number(d.r)) }))
    return { w: s.w === 0 ? 0 : Number(s.w) || null, r, ...(isFailureSet(s) ? { f: true } : {}), ...(setBandsOf(s).length ? { bands: setBandsOf(s) } : {}),
      ...(String(rt) !== String(r) ? { rt: String(rt) } : {}), ...(drops.length ? { drops } : {}) }
  })

// The timed holds of an entry (a plank, a dead hang): done, not a warm-up, a time and no reps.
// `side`: a per-side hold is one row per side (buildWorkSets), so the summary can say which.
const holdSets = entry => (Array.isArray(entry?.sets) ? entry.sets : [])
  .filter(s => s && s.done && !isWarmupRow(s) && Number(s.sec) > 0 && !(Number(s.r) > 0))
  .map(s => ({ sec: Math.round(Number(s.sec)), w: Number(s.w) || 0, ...(s.side === 'L' || s.side === 'R' ? { side: s.side } : {}), ...(isFailureSet(s) ? { f: true } : {}) }))

const secs = sets => sets.reduce((n, s) => n + s.sec, 0)
/** -1, 0 or 1 for holds: by the heaviest added weight first, then by the time held in total. */
export function holdTrendOf(today, last) {
  if (!last?.length) return null
  const dw = top(today) - top(last)
  if (Math.abs(dw) > 1e-9) return dw > 0 ? 1 : -1
  const ds = secs(today) - secs(last)
  return ds ? Math.sign(ds) : 0
}

const top = sets => sets.reduce((m, s) => Math.max(m, s.w), 0)
const reps = sets => sets.reduce((n, s) => n + s.r, 0)

/** -1, 0 or 1: today against last time, by the heaviest set first, then by total reps. */
export function trendOf(today, last) {
  if (!last?.length) return null
  const dw = top(today) - top(last)
  if (Math.abs(dw) > 1e-9) return dw > 0 ? 1 : -1
  const dr = reps(today) - reps(last)
  return dr ? Math.sign(dr) : 0
}

// Partial work belongs on Today even when it supplies no comparison anchor.
function performed(e) {
  return e.sets.flatMap(row => {
    if (!isSideSet(row)) return actual(row) || []
    return ['L', 'R'].flatMap(side => {
      const a = actual(row, side)
      return a ? { ...a, side } : []
    })
  })
}

function nextPlan(st, w, e, routine, cfg, anchor) {
  if (!cfg || (!e.deload && !canProgress(w, e))) return null
  const start = Math.max(Date.now(), (w.completedAt ?? w.end ?? 0) + 1)
  const active = { start, mass: massAt(st, { start }) }
  const built = buildPlannedEntry({ ...st, active }, cfg, routine)
  const work = built.sets.filter(s => !isWarmupRow(s))
  const first = work[0]
  if (!first) return null
  const side = isSideSet(first)
  const opening = side ? first.sides.L : first
  const body = unweighted(built.planned.resistance)
  const weight = body ? null : opening.w ?? null
  const change = cfg.id === e.id && anchor && weight != null
    ? (helps(meaningOf(e)) ? -1 : 1) * (weight - anchor.w) : null
  return {
    id: cfg.id, w: weight, sets: work.length, r: opening.r, side,
    ...(!body && weight == null ? { manual: true } : {}),
    kind: change == null ? null : change > 0 ? 'up' : change < 0 ? 'down' : 'hold',
  }
}

function compareAdp(st, w, e, routine, cfg) {
  const today = performed(e)
  if (!today.length) return null
  const anchor = adpResults(st, e, w)?.anchor
  const prior = adpHistory({ ...st, active: w }, e).find(p => compatible(p.entry, e))
  const last = prior ? performed(prior.entry) : null
  const lastId = prior && canonicalExId(prior.entry.id) !== canonicalExId(e.id) ? prior.entry.id : null
  const prev = prior && actual(indexedWork(prior.entry.sets)[0])
  let trend = null
  if (anchor && prev) {
    const kind = meaningOf(e)
    if (kind === 'assisted') {
      // A smaller pin is not necessarily harder across weigh-ins. Only compare frozen masses.
      const before = effectiveLoad(kind, prev.w, massAt({}, prior.workout))
      const after = effectiveLoad(kind, anchor.w, massAt({}, w))
      if (before != null && after != null) trend = Math.sign(Math.abs(after - before) > 1e-8 ? after - before : anchor.r - prev.r)
    } else trend = Math.sign((helps(kind) ? -1 : 1) * (anchor.w - prev.w) || anchor.r - prev.r)
  }
  return { id: e.id, today, last, lastId, trend, next: nextPlan(st, w, e, routine, cfg, anchor), adp: true }
}

/**
 * Rows for the summary of `w`, read from `st` (which already holds `w`). Cardio is left out (it
 * has its own block, finishCardio).
 * A timed hold is a row like a lift: `holds` today, `lastHolds`, and `nextHold` { sec, w, kind,
 * side } where the routine's progression has one. An exercise that was done both ways in one
 * session (reps, then switched to time) carries both `today` and `holds` in its one row.
 */
export function finishCompare(st, w) {
  const workouts = (st?.workouts || []).filter(x => x && x !== w && x.id !== w?.id && workoutAt(x) < workoutAt(w))
  const rows = []
  const seen = new Set()
  for (const entry of w?.entries || []) {
    if (!entry?.id || seen.has(entry.id)) continue
    const mode = modeOf(entry.target || entry)
    if (mode !== 'reps' && mode !== 'time') continue
    const rid = entryRoutineId(w, entry)
    const routine = rid && materialize(st, (st.routines || []).find(r => r.id === rid))
    const adp = entry.planned?.policy === 'adp'
    const cfg = routine && !routine.excludeFromProgression && (!entry.noProg || (adp && entry.deload)) && !w.noProg && !entry.sessionOnly
      ? (routine.ex || []).find(c => entry.group
        ? JSON.stringify(c?.group?.context) === JSON.stringify(entry.group.context) : c?.id === entry.id) : null
    if (adp) {
      const row = compareAdp(st, w, entry, routine, cfg)
      if (row) { rows.push(row); seen.add(entry.id) }
      continue
    }
    // Keep the native whole-set comparison independent of individual limbs shown on Today.
    const today = workSets(entry)
    const shown = Array.isArray(entry.sets) && entry.sets.some(isSideSet) ? performed(entry) : today
    const holds = holdSets(entry)
    if (!shown.length && !holds.length) continue
    seen.add(entry.id)
    let last = null, lastHolds = null
    for (let i = workouts.length - 1; i >= 0 && ((today.length && !last) || (holds.length && !lastHolds)); i--) {
      const prev = (workouts[i].entries || []).find(e => e?.id === entry.id)
      if (!prev) continue
      if (today.length && !last) { const sets = workSets(prev); if (sets.length) last = sets }
      if (holds.length && !lastHolds) { const sets = holdSets(prev); if (sets.length) lastHolds = sets }
    }
    const loaded = entry.planned?.resistance && !unweighted(entry.planned.resistance)
    let next = null, nextHold = null
    if (cfg && cfg.id !== entry.id) {
      next = nextPlan(st, w, entry, routine, cfg)
    } else if (cfg && modeOf(cfg) === 'time') {
      // What Start will put in the first hold's row, and whether the plan moved it.
      try {
        const built = buildPlannedEntry(st, cfg, routine)
        const first = (Array.isArray(built.sets) ? built.sets : []).find(s => s && !isWarmupRow(s))
        const sec = Math.round(Number(first?.sec ?? built.target?.sec)) || 0
        if (sec > 0 && holds.length) {
          const was = Math.round(Number(entry.target?.sec)) || holds.reduce((m, s) => Math.max(m, s.sec), 0)
          const nw = Number(first?.w ?? built.target?.weight) || 0
          const kind = built.plan?.kind === 'deload' ? 'deload'
            : nw > top(holds) + 1e-9 ? 'up' : nw < top(holds) - 1e-9 ? 'down'
              : sec > was ? 'up' : sec < was ? 'shorter' : 'hold'
          nextHold = { sec, w: nw > 0 ? nw : null, kind, ...(first?.side ? { side: true } : {}) }
        }
      } catch { /* a routine the builder cannot read keeps its row without a "next" */ }
    } else if (cfg && today.length) {
      try {
        const built = buildPlannedEntry(st, cfg, routine)
        let nw = built.target?.weight, nr = built.target?.reps
        // No progression (switched off, or pyramid sets, which never progress): the target's
        // weight says nothing (a pyramid keeps it at 0, its weights are per set), so the next
        // session is read off the rows Start will build, by their heaviest set, the same
        // reference set the trend uses. Nothing to open at (no weight anywhere) says nothing,
        // rather than "0 kg, lighter" for every lift (TestFlight 11-04).
        if (built.plan?.kind === 'off') {
          const rows = (Array.isArray(built.sets) ? built.sets : []).filter(s => s && !isWarmupRow(s))
          const ref = rows.reduce((m, s) => (!m || (Number(s.w) || 0) > (Number(m.w) || 0) ? s : m), null)
          const rw = Number(ref?.w) || 0, rr = Math.round(Number(ref?.r)) || 0
          nw = rw > 0 || (loaded && ref?.w === 0) ? rw : null
          nr = rr > 0 ? rr : null
          if (nw == null && top(today) > 0) nr = null
        }
        // Nothing on the bar today and nothing next time (a dip, a band curl): no "0 kg" either,
        // the way the Today line leaves it out (night QA 146).
        if (!loaded && nw === 0 && top(today) === 0) nw = null
        // A training-max rule plans every set's weight (lib/training-max.ts): 5/3/1 opens each week
        // light and ends on its heaviest set, so its first set against today's top set said
        // "lighter" going into the heaviest week (QA 1.4.7). Its top set against today's is the
        // like-for-like, and the rule's own steps decide the word: a deload week is the deload, a
        // TM raised or a phase moved on (accumulation's reps, intensification) is the step up.
        let tmTop = null
        if (Number(built.target?.tm) > 0 && Array.isArray(built.target?.rowWeights)) {
          const rows = (Array.isArray(built.sets) ? built.sets : []).filter(s => s && !isWarmupRow(s))
          tmTop = rows.reduce((m, s) => (!m || (Number(s.w) || 0) >= (Number(m.w) || 0) ? s : m), null)
          if (tmTop && Number(tmTop.w) > 0) {
            nw = Number(tmTop.w)
            nr = Math.round(Number(tmTop.r)) || nr
          } else tmTop = null
        }
        // A band lift says which bands it opens with; going to a heavier one is the step up.
        const firstWork = (Array.isArray(built.sets) ? built.sets : []).find(s => s && !isWarmupRow(s))
        const nb = firstWork ? setBandsOf(firstWork) : []
        const todayBands = (entry.sets || []).filter(s => s && s.done && !isWarmupRow(s)).map(setBandsOf).filter(b => b.length).at(-1) || []
        const bandUp = nb.length > 0 && todayBands.length > 0 && nb.join('+') !== todayBands.join('+')
        if (nw != null || nr != null) {
          const topR = today.reduce((m, s) => Math.max(m, s.r), 0)
          // Today's weight was your own call, not the plan's (a heavier top set, then back-offs,
          // #1964): opening at that weight for more reps than you got there is a step up, not
          // "same again". A planned weight you just fell short on stays "same again".
          const planned = Number(entry.target?.weight)
          const offPlan = !(planned > 0) || Math.abs(planned - nw) > 1e-9
          const repsAt = today.filter(s => nw != null && Math.abs(s.w - nw) < 1e-9).reduce((m, s) => Math.max(m, s.r), 0)
          const tmDeload = tmTop && built.plan?.policy === 'wendler' && built.target?.wk === 3
          const kind = built.plan?.kind === 'deload' || tmDeload ? 'deload'
            : tmTop && built.plan?.kind === 'up' ? 'up'
            : bandUp ? 'up'
              : nw != null && nw > top(today) + 1e-9 ? 'up'
                : nw != null && nw < top(today) - 1e-9 ? 'down'
                  : nw == null && nr != null && nr > topR ? 'up'
                    : nw == null && nr != null && nr < topR ? 'down'
                      // The same weight for more reps, where the rule itself moved up (accumulation
                      // climbing its rep range, double progression a rep at a time): that is the
                      // step up, not "same again" (QA 1.4.7).
                      : built.plan?.kind === 'up' && nr != null && nr > topR ? 'up'
                        : nw != null && nr != null && offPlan && repsAt > 0 && nr > repsAt ? 'up' : 'hold'
          // `amrap`: the top set of a 5/3/1 week is as many reps as you can, "95 kg × 1+".
          next = { w: nw ?? null, r: nr ?? null, sets: built.target?.sets ?? null, kind, ...(nb.length ? { bands: nb } : {}), ...(tmTop && isFailureSet(tmTop) ? { amrap: true } : {}) }
          if (nr != null && isSideSet(firstWork)) {
            next.r = firstWork.sides.L.r
            next.side = true
          }
        }
      } catch { /* a routine the builder cannot read keeps its row without a "next" */ }
    }
    // Lifted and held in one session: the lift decides the arrow where it has a last time.
    const trend = today.length && (last || !holds.length) ? trendOf(today, last) : holdTrendOf(holds, lastHolds)
    // A single logged side has no whole-set comparison, even on a repeat visit.
    const priorWork = !today.length && shown.length && workouts.some(w =>
      w.entries?.some(e => e?.id === entry.id && Array.isArray(e.sets) && performed(e).length))
    rows.push({ id: entry.id, today: shown, last, trend, next, ...(priorWork ? { priorWork } : {}),
      ...(loaded ? { showZero: true } : {}), ...(holds.length ? { holds, lastHolds, nextHold } : {}) })
  }
  return rows
}

/**
 * The cardio of `w` for the finish summary, which the rows above leave out: one row per cardio
 * exercise with the sets that were done, warm-ups included (a walk to warm up is still a walk).
 * The summary prints them with setLabel, so a treadmill's speed and incline read as logged.
 */
export function finishCardio(w) {
  const rows = []
  for (const entry of w?.entries || []) {
    if (!entry?.id || modeOf({ ...(entry.target || {}), id: entry.id }) !== 'cardio') continue
    const sets = (Array.isArray(entry.sets) ? entry.sets : []).filter(s => s && s.done && (Number(s.min) > 0 || Number(s.speed) > 0))
    if (sets.length) rows.push({ id: entry.id, target: entry.target, sets })
  }
  return rows
}
