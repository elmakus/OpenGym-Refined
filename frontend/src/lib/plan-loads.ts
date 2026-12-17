// A future session supplies its own body mass. The plan only checks the current equipment.
import { loadChoices } from './plates.ts'
import { isBw, modeOf } from './history/modes.ts'
import { isPyramid } from './pyramid.js'
import type { State } from '../types/model.ts'
import type { ExerciseCfg } from '../types/training.ts'

export const planLoadChoices = (S: Partial<State>, cfg: ExerciseCfg) =>
  modeOf(cfg) === 'cardio' ? null : loadChoices(S, cfg, null)

export function unavailablePlanLoads(cfg: ExerciseCfg, loads: ReturnType<typeof planLoadChoices>): ('weight' | number)[] {
  if (!loads || (!loads.list && !loads.balanced)) return []
  // Fixed and pyramid zero both retain their native no-prescribed-load behavior.
  const unavailable = (w: unknown) => w != null && w !== 0 && !loads.valid(w)
  const fields: ('weight' | number)[] = []
  if (Array.isArray(cfg.pyramid) && Array.isArray(cfg.pyramidWeight) &&
      isPyramid({ ...cfg, mode: modeOf(cfg) }) && !isBw(cfg)) {
    const weights = cfg.pyramidWeight
    cfg.pyramid.forEach((_, i) => { if (unavailable(weights[i])) fields.push(i) })
  }
  if (unavailable(cfg.weight)) fields.push('weight')
  return fields
}
