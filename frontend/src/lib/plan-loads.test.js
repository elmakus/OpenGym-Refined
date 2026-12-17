import { expect, it } from 'vitest'
import { planLoadChoices, unavailablePlanLoads } from './plan-loads.ts'
import { withStack } from './dumbbells.ts'

const kg = { unit: 'kg' }
const cable = { id: '2330', mode: 'reps' }
const stack = { ...kg, stackWeights: withStack(kg, cable.id, [5, 10, 15]) }

it('checks the exact configured loads but keeps blank or inherited weights valid', () => {
  for (const mode of ['reps', 'time', 'distance']) {
    const cfg = { ...cable, mode }
    const loads = planLoadChoices(stack, cfg)
    expect(loads.list).toEqual(mode === 'time' ? [0, 5, 10, 15] : [5, 10, 15])
    for (const weight of [undefined, null, 0, 10]) {
      expect(unavailablePlanLoads({ ...cfg, weight }, loads)).toEqual([])
    }
    expect(unavailablePlanLoads({ ...cfg, weight: 7.5 }, loads)).toEqual(['weight'])
  }
})

it('does not add restrictions to cardio or work without a configured load rule', () => {
  const cardio = { ...cable, mode: 'cardio', weight: 7.5 }
  expect(planLoadChoices(stack, cardio)).toBeNull()
  expect(unavailablePlanLoads(cardio, planLoadChoices(stack, cardio))).toEqual([])
  expect(unavailablePlanLoads({ ...cable, weight: 7.5 }, planLoadChoices(kg, cable))).toEqual([])
})

it('uses the assistance equipment list for a plan without imposing a future weigh-in', () => {
  const cfg = { id: '0017', mode: 'reps', weight: 80 }
  const profile = { ...kg, bodyweight: [{ d: '2026-12-17', w: 70 }], stackWeights: withStack(kg, cfg.id, [5, 10, 80]) }
  const loads = planLoadChoices(profile, cfg)
  expect(loads.list).toEqual([5, 10, 80])
  expect(unavailablePlanLoads(cfg, loads)).toEqual([])
})

it('validates two posts directly even though they do not make an inventory list', () => {
  const cfg = { id: '7384', mode: 'reps' }
  const loads = planLoadChoices({ ...kg, loadKind: { [cfg.id]: { kind: 'balanced' } } }, cfg)
  expect(loads.list).toBeNull()
  expect(loads.balanced).toBe(true)
  expect(unavailablePlanLoads({ ...cfg, weight: 21 }, loads)).toEqual(['weight'])
  expect(unavailablePlanLoads({ ...cfg, weight: 21.25 }, loads)).toEqual([])
})

it('uses the timed progression’s own added loads without restricting ordinary unweighted holds', () => {
  const cfg = { id: '0463', mode: 'time', prog: 'time-load', timeLoadWeights: [0, 1, 1.25, 2] }
  const loads = planLoadChoices(kg, cfg)
  expect(loads.list).toEqual([0, 1, 1.25, 2])
  expect(unavailablePlanLoads({ ...cfg, weight: 1.25 }, loads)).toEqual([])
  expect(unavailablePlanLoads({ ...cfg, weight: 1.5 }, loads)).toEqual(['weight'])
  const ordinary = { ...cfg, prog: 'off', weight: 0 }
  expect(unavailablePlanLoads(ordinary, planLoadChoices(kg, ordinary))).toEqual([])
})
