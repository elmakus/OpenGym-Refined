import { describe, expect, it } from 'vitest'
import { freeSwapConfig } from './swap-plan.ts'
import { pickedExerciseConfig } from './history.ts'

const BENCH = '0025'     // barbell bench press
const PULLDOWN = '0150'  // lat pulldown
const HOLD = '10565'     // a timed hold
const HOLD2 = '6560'     // another timed hold
const ONE_ARM = '1952'   // a per-side lift
const BIKE = '2138'      // cardio
const S = { workouts: [], unit: 'kg' }

describe('a free swap keeps the slot\'s plan (Discord)', () => {
  it('reps to reps: the slot\'s sets, range and rest, the new exercise\'s own weight', () => {
    const slot = { id: BENCH, mode: 'reps', sets: 4, reps: 12, repsMin: 8, weight: 80, restSec: 150, prog: 'double' }
    expect(freeSwapConfig({ ...slot, prog: 'adp', repsMin: undefined }, ONE_ARM, S)).toMatchObject({ repsMin: 20, reps: 24 })
    expect(freeSwapConfig({ ...slot, repsMin: 12 }, ONE_ARM, S)).toMatchObject({ repsMin: 24, reps: 24 })
    const cfg = freeSwapConfig(slot, PULLDOWN, S)
    expect(cfg).toMatchObject({ mode: 'reps', sets: 4, reps: 12, repsMin: 8, restSec: 150 })
    // 80 kg on the bench says nothing about the pulldown.
    expect(cfg?.weight).toBe(pickedExerciseConfig(PULLDOWN, undefined, S).weight)
    expect(cfg?.prog).toBeUndefined()
  })
  it('a slot without a range drops one, and "No timer" travels as itself', () => {
    const cfg = freeSwapConfig({ id: BENCH, mode: 'reps', sets: 5, reps: 5, restOff: true }, PULLDOWN, S)
    expect(cfg).toMatchObject({ sets: 5, reps: 5, restOff: true })
    expect(cfg?.repsMin).toBeUndefined()
    expect(cfg?.restSec).toBeUndefined()
  })
  it.each([0, NaN, Infinity, -1])('declines a hold of %s seconds', sec => {
    expect(freeSwapConfig({ id: HOLD, mode: 'time', sets: 2, sec }, HOLD2, S)).toBeNull()
  })
  it('a hold to a hold keeps the seconds', () => {
    expect(freeSwapConfig({ id: HOLD, mode: 'time', sets: 2, sec: 60, restSec: 45 }, HOLD2, S)).toMatchObject({ mode: 'time', sets: 2, sec: 60, restSec: 45 })
  })
  it('counts per-side reps on both sides: 10 each way is 20, and back', () => {
    expect(freeSwapConfig({ id: BENCH, mode: 'reps', sets: 3, reps: 10, repsMin: 8 }, ONE_ARM, S)).toMatchObject({ side: true, reps: 20, repsMin: 16 })
    expect(freeSwapConfig({ id: ONE_ARM, mode: 'reps', side: true, sets: 3, reps: 24 }, PULLDOWN, S)).toMatchObject({ reps: 12 })
  })
  it('uses the saved backup shape when per-side logging was switched off', () => {
    const slot = { id: BENCH, sets: 3, repsMin: 8, reps: 12 }
    const cfg = freeSwapConfig(slot, ONE_ARM, S, { mode: 'reps', sets: 5, reps: 10 })
    expect(cfg).toMatchObject({ sets: 3, repsMin: 8, reps: 12 })
    expect(cfg?.side).toBeUndefined()
  })
  it('rejects incompatible measurements and targets that cannot be represented exactly', () => {
    const slot = { id: BENCH, mode: 'reps', sets: 4, reps: 8, restSec: 150 }
    expect(freeSwapConfig(slot, HOLD, S)).toBeNull()
    expect(freeSwapConfig(slot, BIKE, S)).toBeNull()
    expect(freeSwapConfig({ id: HOLD, mode: 'time', sets: 2, sec: 60 }, PULLDOWN, S)).toBeNull()
    expect(freeSwapConfig(null, PULLDOWN, S)).toBeNull()
    expect(freeSwapConfig({ ...slot, side: true, reps: 15 }, PULLDOWN, S)).toBeNull()
    expect(freeSwapConfig({ ...slot, repsMin: 8, reps: 500 }, ONE_ARM, S)).toMatchObject({ repsMin: 16, reps: 1000 })
    expect(freeSwapConfig({ ...slot, reps: 501 }, ONE_ARM, S)).toBeNull()
  })
  it('preserves bodyweight bounds, side and transition rest, and the superset context', () => {
    const rest = { restOff: true, sideRestSec: 5, nextRestOff: true, warmupRestOff: true, sg: 'a', sgRest: 33, sgGap: 9 }
    expect(freeSwapConfig({ id: BENCH, sets: 2, bodyweight: true, reps: 8, repsMax: 12, ...rest }, ONE_ARM, S))
      .toMatchObject({ sets: 2, repsMin: 16, reps: 24, ...rest })
  })
})
