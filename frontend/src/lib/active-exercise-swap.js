import { supersetUnits, unitOf } from './history.ts'
import { setSpanAt } from './history/row-edit.ts'
import { isWarmupRow, hasCompletedWork } from './workout-model.ts'

function hasLoggedSet(entry) {
  return Array.isArray(entry?.sets) && entry.sets.some(hasCompletedWork)
}

// Delayed pickers still belong to the same slot and its original neighbours.
export function sameOccurrence(active, expected, index) {
  if (!active || active.id !== expected.id || active.editingWorkoutId !== expected.editingWorkoutId ||
      !!active.backfill !== !!expected.backfill) return false
  const unit = a => unitOf(supersetUnits(a.entries), index).map(i => {
    const e = a.entries[i]
    return [i, e?.id, e?.rid, e?.sg, e?.swapFrom, e?.addedInSession]
  })
  return JSON.stringify(unit(active)) === JSON.stringify(unit(expected))
}

const measured = row => row.held || row.planSec != null

export const pastLog = active => !!(active?.editingWorkoutId || active?.backfill)

export function canSwap(active, index, work) {
  const entry = active?.entries?.[index]
  return !!entry && !entry.group && work?.owner?.idx !== index && (pastLog(active) || !hasLoggedSet(entry)) &&
    !entry.sets.some(measured)
}

// Preserve a set's own rest by ordinal within its phase, including timed L/R spans.
function keepSetRest(from, to) {
  for (const warm of [true, false]) {
    const prev = from.filter(r => isWarmupRow(r) === warm)
    const next = to.filter(r => isWarmupRow(r) === warm)
    for (let i = 0, j = 0; i < prev.length && j < next.length;) {
      const a = setSpanAt(prev, i)[1], b = setSpanAt(next, j)[1]
      for (let n = 0; n < b; n++) {
        const rest = prev[i + Math.min(n, a - 1)].restSec
        if (rest != null) next[j + n].restSec = rest
      }
      i += a
      j += b
    }
  }
}

/**
 * Swap one exact active-workout occurrence.
 *
 * Unlogged occurrences are replaced in place. Logged results are never relabelled: after explicit
 * confirmation, the replacement is inserted beside the original. A logged group member also
 * requires an explicit choice to keep the replacement in the group or detach it after the group.
 */
export function swapActiveExercise(active, index, replacement, {
  loggedConfirmed = false,
  groupDisposition
} = {}) {
  if (!active || !Array.isArray(active.entries) || !replacement || index < 0 || index >= active.entries.length) return null

  const current = active.entries[index]
  if (current.group || current.sets?.some(measured)) return null
  if (!hasLoggedSet(current)) {
    if (replacement.sessionOnly) keepSetRest(current.sets, replacement.sets)
    const metadata = Object.fromEntries(Object.entries(current).filter(([key]) => (
      !['id', 'target', 'plan', 'planned', 'deload', 'carried', 'sets', 'sg', 'openingReason', 'loadBasis'].includes(key)
    )))
    // An undone closing row can disappear here. Keep the consumed boundary on
    // its slot without assigning any of its results or rounds to the new rows.
    if (current.sg) for (const row of current.sets) {
      if (row.closesRound && Number.isSafeInteger(row.restRound) && row.restRound > (metadata.swappedThroughRound ?? 0)) {
        metadata.swappedThroughRound = row.restRound
      }
    }
    active.entries[index] = {
      ...metadata, ...replacement, ...(current.sg ? { sg: current.sg } : {}),
      // What the slot was before, kept to the end of the session and into the saved workout: the
      // replacement did the slot's job, so lib/leftovers.js must not offer the original next time.
      swapFrom: [...(Array.isArray(current.swapFrom) ? current.swapFrom : []), current.id],
    }
    active.cur = index
    return { inserted: false, index }
  }

  if (!loggedConfirmed) return { needsConfirmation: true, grouped: !!current.sg, index }
  if (current.sg && !['keep', 'detach'].includes(groupDisposition)) {
    return { needsConfirmation: true, grouped: true, index }
  }

  const unit = unitOf(supersetUnits(active.entries), index)
  const keepGroup = current.sg && groupDisposition === 'keep'
  const insertAt = keepGroup ? index + 1 : (unit.length > 1 ? unit.at(-1) + 1 : index + 1)
  active.entries.splice(insertAt, 0, {
    ...replacement,
    // A swap does not change which routine the slot belongs to — carry its `rid` the same
    // way `sg` is carried, so a combined session's WorkoutDetail groups stay contiguous.
    ...(current.rid ? { rid: current.rid } : {}),
    ...(keepGroup ? { sg: current.sg } : {})
  })
  active.cur = insertAt
  return { inserted: true, index: insertAt }
}
