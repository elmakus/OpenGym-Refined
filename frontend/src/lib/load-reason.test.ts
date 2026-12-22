import { afterEach, expect, it } from 'vitest'
import type { Entry, SetRow } from '../types/model.ts'
import type { LoadReason } from '../types/training.ts'
import { _setLangState } from './i18n-core.ts'
import { loadExplanation } from './load-reason.ts'

afterEach(() => _setLangState('en', {}, null, null, true, false))
const e: Entry = { id: '2330', sets: [], loadBasis: 'total' }
const entry = (loadReason: LoadReason, row: SetRow = {}) => ({ w: loadReason.selected, loadReason, ...row })
const correction: LoadReason = {
  kind: 'adp', source: { set: 1, w: 62.5, r: 2, side: 'R', d: '2026-11-04' }, min: 10, max: 15,
  selected: 45, target: 43.75, choice: 'direction', tie: 42.5, change: -0.3, capped: true,
}

it('explains the actual capped decision, source and tie in up to two decimals', () => {
  const row = entry(correction)
  const text = loadExplanation(e, row, false).join(' ')
  for (const s of ['2026', 'Set 1', '62.5 kg', 'Weaker side', 'Right', '2 reps', '10–15', '-30%', '43.75 kg', '45 kg', '42.5 kg', 'smaller change']) expect(text).toContain(s)
  expect(text).not.toMatch(/\.00|\.50 /)
  _setLangState('pl', {}, null, null, true, false)
  expect(loadExplanation(e, row, false).join(' ')).toContain('43,75 kg')
  _setLangState('ar', {}, null, null, true, false)
  expect(loadExplanation(e, row, false).join(' ')).toContain('\u2066')
})

it('protects hidden targets regardless of completion, reveal, copy or manual status', () => {
  for (const done of [false, true]) for (const repOrigin of ['revealed', 'manual', 'copied'] as const) {
    const row = entry(correction, { done, w: 55, repOrigin, weightOrigin: 'manual' })
    const text = loadExplanation(e, row, true).join(' ')
    for (const s of ['55 kg', 'manually', '45 kg', 'Right', '62.5 kg', '2 reps', 'below range']) expect(text).toContain(s)
    expect(text).toMatch(/capped at -30%.*43\.75 kg.*42\.5 kg.*smaller change/)
    expect(text).not.toMatch(/10–15|10 reps|15 reps/)
    expect(loadExplanation({ ...e, deload: true }, row, true)).toEqual(loadExplanation(e, row, false))
  }
})

it('does not turn an exact maximum into a live increase or reveal equality later', () => {
  const source = { set: 1, r: 12, w: 50 }
  const live: LoadReason = { kind: 'adp', source, min: 8, max: 12, selected: 50 }
  expect(loadExplanation(e, entry(live), false).join(' ')).toContain('Keep the same load')
  const earned = entry({ ...live, source: { ...source, d: '2026-11-02' }, selected: 52.5, change: 0.04, target: 52, choice: 'direction' })
  const visible = loadExplanation(e, earned, false).join(' ')
  expect(visible).toMatch(/Top of the range.*4%.*52 kg.*52.5 kg/)
  const hidden = loadExplanation(e, earned, true).join(' ')
  expect(hidden).toMatch(/12 reps.*in range.*52.5 kg/)
  expect(hidden).toMatch(/4%.*52 kg/)
  expect(hidden).not.toMatch(/Top|8–12/)
})

it('never reconstructs a historical body mass from selected assistance, and labels a genuine one-step fallback', () => {
  const help: Entry = { ...e, id: '0017', loadBasis: 'assistance' }
  const reason: LoadReason = { kind: 'adp', source: { set: 1, w: 30, r: 10, d: '2026-11-10' }, min: 6, max: 10,
    selected: 25, target: 28, change: 0.04, choice: 'direction' }
  const layout: NonNullable<Parameters<typeof loadExplanation>[4]> = {}
  const text = loadExplanation(help, entry(reason), false, 'kg', layout).join(' ')
  expect(layout.trend).toBeUndefined()
  expect(text).toMatch(/30 kg of assistance.*28 kg of assistance.*25 kg of assistance.*5 kg less assistance\./)
  expect(text).not.toMatch(/50 kg|52 kg|55 kg|makes this set harder/)
  const skipped = entry({ ...reason, choice: 'step', target: undefined, change: undefined })
  expect(loadExplanation(help, skipped, false).join(' ')).toContain('One available step')
  expect(loadExplanation(help, skipped, false).join(' ')).not.toContain('%')
  expect(loadExplanation(help, entry(reason), true).join(' ')).toMatch(/4%.*28 kg/)
  expect(loadExplanation(help, entry(reason), true).join(' ')).not.toMatch(/Body weight|Top|6–10/)
})

it('explains different side recommendations once and uses the stored convention', () => {
  const last = entry({ kind: 'last', selected: 25, set: 2, w: 25, left: { selected: 20 }, right: { selected: 25 } })
  expect(loadExplanation({ ...e, loadBasis: 'side' }, last, false).join(' ')).toMatch(/Set 2.*Left.*20 kg per side.*Right.*25 kg per side/)
  for (const [loadBasis, label] of [['each', 'per dumbbell'], ['added', 'added'], ['plates', 'of added plates in total'],
    ['system', 'including the base'], ['total', 'total']] as const) {
    const result = loadExplanation({ ...e, loadBasis }, entry({ kind: 'plan', selected: 40 }), false)
    expect(result).toEqual(['Your plan specified 40 kg ' + label + '.'])
  }
})

it('gives the manual fact alone for a blank baseline and handles a legacy row without reconstruction', () => {
  const missing = entry({ kind: 'missing', cause: 'history', selected: null })
  expect(loadExplanation(e, missing, true).join(' ')).toContain('Enter the weight')
  expect(loadExplanation(e, { ...missing, weightOrigin: 'manual', w: 45 }, true)).toEqual(['You entered 45 kg total manually.'])
  expect(loadExplanation(e, { w: 25, done: true }, false)).toEqual(['The reason for this weight is unavailable.'])
  expect(loadExplanation(e, entry({ kind: 'optional', selected: 0 }), false)).toEqual(['No extra weight was prescribed.'])
})

it('omits a redundant equipment line and keeps safe warm-up detail under Hide', () => {
  const ramp: LoadReason = { kind: 'ramp', w: 15, pct: 50, target: 7.5, selected: 7.5, choice: 'down' }
  expect(loadExplanation(e, entry(ramp), true)).toHaveLength(2)
  const snapped = entry({ ...ramp, pct: 75, target: 11.25, selected: 10 })
  expect(loadExplanation(e, snapped, true).join(' ')).toMatch(/75%.*15 kg.*11\.25 kg.*10 kg.*below/)
  const gap = entry({ kind: 'ramp', w: 50, from: 25, target: 37.5, selected: 37.5 })
  expect(loadExplanation(e, gap, false).join(' ')).not.toContain('%')
})

it('shows no invented data on a partially populated active row', () => {
  for (const loadReason of [
    { kind: 'adp', selected: 50, min: 8, max: 12 },
    { kind: 'estimate', selected: 30, inputs: [null], midpoint: 9 },
    { kind: 'fallback', selected: 20, w: 20 },
    { kind: 'ramp', selected: 10, pct: 75 },
    { kind: 'inherit', selected: 25 },
    { kind: 'native', selected: 40, w: 40, policy: 'unknown' },
  ]) {
    const row: SetRow = JSON.parse(JSON.stringify({ w: loadReason.selected, loadReason }))
    expect(loadExplanation(e, row, false)).toEqual(['The reason for this weight is unavailable.'])
  }
})

it('keeps the estimate and equipment rounding visible while hiding its rep midpoint and native rep rules', () => {
  const estimate = entry({ kind: 'estimate', selected: 55, target: 54.83, estimate: 54.8311, midpoint: 8.5, choice: 'nearest',
    inputs: [{ d: '2026-11-05', set: 1, w: 50, r: 12 }] })
  expect(loadExplanation(e, estimate, false).join(' ')).toMatch(/50 kg.*12 reps.*54\.8311 kg.*8\.5.*54\.83 kg.*55 kg/)
  const hidden = loadExplanation(e, estimate, true).join(' ')
  expect(hidden).toMatch(/54\.8311 kg.*Rounded to 54\.83 kg.*55 kg.*closest/)
  expect(hidden).not.toMatch(/8\.5 reps|middle of the range/)
  const native = entry({ kind: 'native', selected: 55, choice: 'step', rule: 'double', policy: 'greyskull', w: 50, goal: 12,
    last: 24, ok: true, low: 12 })
  expect(loadExplanation(e, native, false).join(' ')).toMatch(/Greyskull LP.*24 reps.*twice the target.*55 kg/)
  expect(loadExplanation(e, native, true).join(' ')).not.toMatch(/twice|double|12|24|%|target/)
})
