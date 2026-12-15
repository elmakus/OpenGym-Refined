import { describe, expect, it } from 'vitest'
import { progressionGuidance } from './progression-copy.js'

describe('policy-labelled progression guidance', () => {
  it('keeps the harder variation hint without disclosing hidden reps or changing the prescription', () => {
    const key = '{0} sets of {1}. Time to add weight or try a harder variation.'
    const plan = { policy: 'adp', kind: 'hold', reps: 10, harderVariation: true, why: [key, 6, 10] }
    expect(progressionGuidance(plan, true).why).toEqual([key, 6, '–'])
    expect(progressionGuidance({ ...plan, reps: 8, why: [key, 6, 8] }, true)).toEqual(progressionGuidance(plan, true))
    expect(progressionGuidance(plan).why).toEqual([key, 6, 10])
  })

  it('keeps the calculated outcome and identifies the policy that produced it', () => {
    const why = ['Every rep last time. {0} {1} more.', 2.5, 'kg']

    expect(progressionGuidance({ policy: 'linear', kind: 'up', weight: 62.5, why }))
      .toEqual({ policyLabel: 'Linear progression', why })
  })

  it('labels hold and deload outcomes without changing their calculated reasons', () => {
    const hold = ['Missed reps last time. Same weight again ({0} of {1} to go).', 2, 3]
    const deload = ['Missed reps. Reset to {0} {1} and work back up.', 55, 'kg']

    expect(progressionGuidance({ policy: 'double', kind: 'hold', why: hold }))
      .toEqual({ policyLabel: 'Double progression', why: hold })
    expect(progressionGuidance({ policy: 'greyskull', kind: 'deload', why: deload }))
      .toEqual({ policyLabel: 'Greyskull LP', why: deload })
  })

  it('labels a baseline outcome and omits policies with no visible outcome', () => {
    const baseline = ['Nothing logged yet, so this session sets the baseline.']
    expect(progressionGuidance({ policy: 'linear', kind: 'first', why: baseline }))
      .toEqual({ policyLabel: 'Linear progression', why: baseline })
    expect(progressionGuidance({ policy: 'off', kind: 'off' })).toBeNull()
    expect(progressionGuidance({ policy: 'linear', kind: 'first' })).toBeNull()
    expect(progressionGuidance(null)).toBeNull()
  })

  it('marks a reason that names its rule already, so the label is not said twice (QA 1.4.7)', () => {
    const start = ['5/3/1 starts at week 1 on a training max of {0} {1}, from your plan.', 100, 'kg']
    expect(progressionGuidance({ policy: 'wendler', kind: 'hold', why: start })).toEqual({ policyLabel: '5/3/1', why: start, named: true })
    const acc = ['Accumulation starts at {0} reps on a training max of {1} {2}, from your plan.', 8, 100, 'kg']
    expect(progressionGuidance({ policy: 'accumulation', kind: 'hold', why: acc })).toMatchObject({ named: true })
    const int = ['Intensification: {0} reps at {1} {2} ({3} of {4} good sessions).', 4, 80, 'kg', 1, 4]
    expect(progressionGuidance({ policy: 'accumulation', kind: 'hold', why: int })).toMatchObject({ named: true })
    const missed = ['Not every set made it. Same {0} reps at {1} {2} again.', 9, 65, 'kg']
    expect(progressionGuidance({ policy: 'accumulation', kind: 'hold', why: missed })).toEqual({ policyLabel: 'Accumulation / intensification', why: missed })
  })
})

it('suppresses numerical guidance even without a top-level rep hint', () => {
  const plan = { policy: 'linear', kind: 'up', why: ['Aim for {0}.', 13] }
  expect(progressionGuidance(plan, true)).toBeNull()
  expect(progressionGuidance({ ...plan, kind: 'programme' }, true)).toBeNull()
})
