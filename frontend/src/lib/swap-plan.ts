import { pickedExerciseConfig, modeOf } from './history.ts'
import { canTimeLoad } from './plates.ts'
import { validTimeLoad } from './progression.ts'
import { withBounds } from './exercise-groups.ts'
import { PLAN_MAX_SETS, repBounds } from './work-evidence.ts'
import type { StartState } from '../types/history.ts'
import type { ExerciseCfg } from '../types/training.ts'

// A live swap keeps the slot's job. The replacement supplies its own load, mode and policy.
export function freeSwapConfig(slot: ExerciseCfg | null | undefined, id: string, S: StartState | null | undefined, own?: ExerciseCfg | null) {
  const start = { ...(own ?? pickedExerciseConfig(id, undefined, S)), id }
  if (!slot || modeOf(slot) !== modeOf(start) || !Number.isInteger(slot.sets) || slot.sets! < 1 || slot.sets! > PLAN_MAX_SETS) return null
  const out: ExerciseCfg = { ...start, sets: slot.sets }
  for (const key of ['restSec', 'restOff', 'warmupRestSec', 'warmupRestOff', 'sideRestSec', 'sideRestOff', 'nextRestSec', 'nextRestOff', 'sg', 'sgName', 'sgGap', 'sgRest', 'sgCircuit']) {
    if (slot[key] != null) out[key] = slot[key]
    else delete out[key]
  }
  if (modeOf(start) === 'time') {
    if (slot.prog === 'time-load' || out.prog === 'time-load') {
      // A fixed hold cannot carry a range, and a range cannot be invented for a fixed hold.
      if (slot.prog !== out.prog) return null
      const hold = { ...out, sec: slot.sec, secMax: slot.secMax }
      return canTimeLoad(hold) && validTimeLoad(hold) ? hold : null
    }
    return Number.isFinite(slot.sec) && slot.sec! > 0 ? { ...out, sec: slot.sec } : null
  }
  const bounds = repBounds(slot)
  if (modeOf(start) !== 'reps' || !bounds) return null
  const cfg = withBounds({ ...out, id }, bounds)
  if (cfg && bounds[0] === bounds[1] && slot.repsMin == null && slot.repsMax == null && !cfg.prog) delete cfg.repsMin
  return cfg
}
