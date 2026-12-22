// Plate loading for a set row: which plates go on for THIS weight, from the plates you own.
//
// bar.js knows the bar and splits what is beyond it per side. This module turns that number
// into plates ("45 + 5"), and does the same for a single stack (a dip belt, a landmine, a
// plate-loaded machine, a sled). Both read the plate inventory in S.plates: pairs per
// denomination, kept per unit like the bar weight is — a 45 lb plate is a 45 lb plate, a unit
// switch does not turn it into a 20.4 kg one — so a profile with no inventory of its own gets
// the standard set for its unit, six pairs of each, which is a rack, not a home gym.
//
// Logged weights stay the total on the bar (or the added load).

import { exerciseOf as exOf, weightIncrement, defaultIncrement } from './exercises.ts'
import { usesBar, barTypeWeight } from './bar.ts'
import { isBw, modeOf } from './history/modes.ts'
import { helps, massAt, resistanceOf, validLoad } from './work-evidence.ts'
import { bellsIn, cleanWeights, dbLoadFor, ownedWeightsFor, ownedFloor, ownedDown, ownedUp, STACK_EQ } from './dumbbells.ts'
import type { Millis, State, WeightUnit } from '../types/model.ts'
import type { DropGrid, ExerciseCfg, LoadBasis, LoadChoice, SideSetRow } from '../types/training.ts'
import type { ExOrId, LoadKind, PlateInventory, PlateStack, RowLoad } from '../types/library.ts'

type PlateState = Partial<State> | null | undefined
/** S.plates as the writers below hand it back. */
type PlateLists = NonNullable<State['plates']>

/** The plate sizes the inventory editor lists, heaviest first, per unit. The kg list has the
 *  2, 1.5 and 1 kg change plates of gyms that stock whole and half kilos (#510, Discord "1 kg /
 *  2 kg discs"), and the lb list the 1 lb and 0.5 lb fractional plates. */
export const PLATE_SIZES: Record<WeightUnit, number[]> = {
  kg: [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5],
  lb: [45, 35, 25, 15, 10, 5, 2.5, 1.25, 1, 0.5],
}
/** Sizes a gym without an inventory of its own is assumed NOT to have: the standard set, the
 *  one every profile had before, stays exactly what it was. */
const UNCOMMON: Record<WeightUnit, Set<number>> = { kg: new Set([2, 1.5, 1, 0.5]), lb: new Set([15, 1.25, 1, 0.5]) }
/** Pairs of each size the default inventory holds — plenty, the way a rack is. */
export const DEFAULT_PAIRS = 6

/** Equipment that loads a single stack rather than two sides of a bar. */
const SINGLE_EQ: Set<string | undefined> = new Set(['weighted', 'sled machine'])

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0)
const unitOf = (S: PlateState): WeightUnit => (S?.unit === 'lb' ? 'lb' : 'kg')

// Both choices this module reads are stored with the time they were made, the way a Structural
// Balance override is: S.loadKind[exId] is `{ kind, _ts }` and S.plates[unit] is
// `{ [size]: pairs, …, _ts }`. Going back to the default — the equipment's own loading, the
// standard plate set — is written as a stamped entry too (`kind: null`; a list with no sizes)
// rather than a deleted key, so it wins a sync against the other device's older choice instead
// of coming back from it (lib/sync-merge.js keeps whichever side set a key last).

/** The sizes of a stored plate list with their counts, `_ts` and junk keys left out. */
const sizesOf = (entry: unknown): [string, unknown][] => (entry && typeof entry === 'object' && !Array.isArray(entry)
  ? Object.entries(entry).filter(([k]) => num(k) > 0)
  : [])

/** Whether this profile counts its own plates for its unit, rather than loading the standard set. */
export const ownsPlates = (S: PlateState): boolean => sizesOf(S?.plates?.[unitOf(S)]).length > 0

/**
 * The plates this profile can load, heaviest first: [{ w, n }] with n pairs of each size (a
 * single stack loads both plates of a pair, see rowLoad). S.plates[unit] is { [size]: count, _ts }; absent or without any
 * size → the default set.
 */
export function inventoryFor(S: PlateState): PlateInventory {
  const unit = unitOf(S)
  const own = sizesOf(S?.plates?.[unit])
  const out: PlateInventory = []
  if (own.length) {
    for (const [k, v] of own) {
      const w = num(k), n = Math.floor(num(v))
      if (w > 0 && n > 0) out.push({ w, n })
    }
  } else {
    for (const w of PLATE_SIZES[unit]) if (!UNCOMMON[unit].has(w)) out.push({ w, n: DEFAULT_PAIRS })
  }
  return out.sort((a, b) => b.w - a.w)
}

/**
 * S.plates with `n` pairs of size `w` for the profile's unit, stamped. The first change copies
 * the standard set in, so the list the inventory sheet shows is always the one the rows load from.
 */
export function withPlatePairs(S: PlateState, w: number, n: unknown, now: Millis = Date.now()): PlateLists {
  const unit = unitOf(S)
  const list = ownsPlates(S)
    ? Object.fromEntries(sizesOf(S!.plates![unit]))
    : Object.fromEntries(inventoryFor(S).map(p => [p.w, p.n]))
  list[w] = Math.max(0, Math.round(num(n)))
  return { ...(S?.plates || {}), [unit]: { ...list, _ts: now } }
}

/**
 * The sizes the inventory editor lists for this profile's unit, heaviest first: the usual ones,
 * plus any size of its own (#886: a gym with 3 and 4 kg plates, 0.25 kg micro plates).
 */
export function plateSizesFor(S: PlateState): number[] {
  const unit = unitOf(S)
  const own = sizesOf(S?.plates?.[unit]).map(([k]) => num(k))
  return [...new Set([...PLATE_SIZES[unit], ...own])].sort((a, b) => b - a)
}

/** Whether a size is one a plate can be: positive, under 100, on the quarter grid the loader counts in. */
export const isPlateSize = (w: unknown): boolean => {
  const n = num(w)
  return n > 0 && n < 100 && Math.abs(n * Q - Math.round(n * Q)) < 1e-9
}

/** Whether `w` is one of the usual sizes for the profile's unit (a size of its own can be removed). */
export const isStandardPlate = (S: PlateState, w: unknown): boolean => PLATE_SIZES[unitOf(S)].includes(num(w))

/**
 * S.plates without the size `w` for the profile's unit, stamped (#886). A usual size stays in the
 * editor at 0 pairs; a size of its own leaves the list. The rest of the list is kept as it was, the
 * standard set copied in first like withPlatePairs.
 */
export function withoutPlateSize(S: PlateState, w: unknown, now: Millis = Date.now()): PlateLists {
  const unit = unitOf(S)
  const list = ownsPlates(S)
    ? Object.fromEntries(sizesOf(S!.plates![unit]))
    : Object.fromEntries(inventoryFor(S).map(p => [p.w, p.n]))
  if (isStandardPlate(S, w)) list[num(w)] = 0
  else for (const k of Object.keys(list)) if (num(k) === num(w)) delete list[k]
  // Nothing left at all would read as "the standard set" again; keep one zero so it stays "none".
  if (!Object.keys(list).length) list[PLATE_SIZES[unit][0]!] = 0
  return { ...(S?.plates || {}), [unit]: { ...list, _ts: now } }
}

/** S.plates with the profile's unit back on the standard set: a stamped list with no sizes. */
export const withStandardPlates = (S: PlateState, now: Millis = Date.now()): PlateLists => ({ ...(S?.plates || {}), [unitOf(S)]: { _ts: now } })

/**
 * An exercise's own loading as S.loadKind stores it: 'pairs' | 'single' | 'balanced' | 'none', or null when
 * the equipment decides. A bare string is how the first builds of plate loading stored it, and
 * still reads as that kind.
 */
export function loadKindOf(value: unknown): LoadKind | null {
  const k = value && typeof value === 'object' ? (value as { kind?: unknown }).kind : value
  return k === 'pairs' || k === 'single' || k === 'balanced' || k === 'none' ? k : null
}

/** S.loadKind with the exercise's loading set to `kind`, or back on its equipment's for null. */
export const withLoadKind = (map: State['loadKind'] | null, exId: string, kind: unknown, now: Millis = Date.now()): NonNullable<State['loadKind']> =>
  ({ ...(map || {}), [exId]: { kind: loadKindOf(kind), _ts: now } })

/** The count of one size in this profile's inventory (0 when it has none). */
export const pairsOf = (S: PlateState, w: number): number => inventoryFor(S).find(p => p.w === w)?.n || 0

// Everything is done in quarter-units so 1.25 and 2.5 stay exact integers.
const Q = 4
const q = (w: number) => Math.round(w * Q)

/**
 * Plates for `weight`, from `inv` ([{ w, n }], heaviest first). Heaviest-first greedy when that
 * lands exactly — the way a bar is loaded in practice. When greedy misses, or the fewest
 * plates are required for linked posts, find the smallest exact stack, biased to
 * heavier plates on ties. When nothing hits it, the closest load BELOW and what is missing.
 *   → { plates: [w, …] heaviest first, missing: number }   (missing 0 = exact)
 */
export function plateStack(weight: unknown, inv: PlateInventory | null | undefined, fewest = false): PlateStack {
  const requested = Math.max(0, num(weight))
  const target = Math.floor(requested * Q)
  if (target === 0) return { plates: [], missing: requested }
  const items = (inv || []).filter(p => p.w > 0 && p.n > 0).sort((a, b) => b.w - a.w)
  // 1. greedy
  const greedy: number[] = []
  let left = target
  for (const p of items) {
    const unit = q(p.w)
    let k = Math.min(p.n, Math.floor(left / unit))
    while (k-- > 0) { greedy.push(p.w); left -= unit }
  }
  // At or beyond everything you own, greedy has already put every plate on and the rest is
  // missing. The search below would only find that again, with a table as long as the target:
  // a typo like 9999 in a weight field built it on every keystroke.
  const all = items.reduce((sum, p) => sum + q(p.w) * p.n, 0)
  if (target >= all || (left === 0 && !fewest)) return { plates: greedy, missing: requested - (target - left) / Q }
  // 2. exact fit with the fewest plates: f[i][s] = min plates using sizes i.. to make s
  const n = items.length
  const INF = 1e9
  const f = Array.from({ length: n + 1 }, () => new Int32Array(target + 1).fill(INF))
  f[n]![0] = 0
  for (let i = n - 1; i >= 0; i--) {
    const unit = q(items[i]!.w), cap = items[i]!.n
    for (let s = 0; s <= target; s++) {
      let best = f[i + 1]![s]!
      for (let k = 1; k <= cap && k * unit <= s; k++) {
        const v = f[i + 1]![s - k * unit]!
        if (v + k < best) best = v + k
      }
      f[i]![s] = best
    }
  }
  // The heaviest reachable sum at or below the target (the target itself when it fits).
  let sum = target
  while (sum > 0 && f[0]![sum]! >= INF) sum--
  const plates: number[] = []
  let s = sum
  for (let i = 0; i < n; i++) {
    const unit = q(items[i]!.w), cap = items[i]!.n
    // Largest k that still leaves an optimal remainder → heavier plates on ties.
    for (let k = Math.min(cap, Math.floor(s / unit)); k >= 0; k--) {
      if (f[i + 1]![s - k * unit]! + k === f[i]![s]) {
        for (let j = 0; j < k; j++) plates.push(items[i]!.w)
        s -= k * unit
        break
      }
    }
  }
  return { plates, missing: requested - sum / Q }
}

/**
 * Going from one stack to the next: what comes off and what goes on (multiset difference),
 * each heaviest first. { strip: [w…], add: [w…] } — both empty when nothing changes.
 */
export function plateDelta(prev: number[] | null | undefined, next: number[] | null | undefined): { strip: number[]; add: number[] } {
  const count = (arr: number[] | null | undefined) => { const m = new Map<number, number>(); for (const w of arr || []) m.set(w, (m.get(w) || 0) + 1); return m }
  const a = count(prev), b = count(next)
  const strip: number[] = [], add: number[] = []
  for (const [w, n] of a) for (let i = 0; i < n - (b.get(w) || 0); i++) strip.push(w)
  for (const [w, n] of b) for (let i = 0; i < n - (a.get(w) || 0); i++) add.push(w)
  const desc = (x: number, y: number) => y - x
  return { strip: strip.sort(desc), add: add.sort(desc) }
}

// Only an explicit choice can say that a machine's two linked posts allow unequal loads.
export function canBalance(S: PlateState, cfg: ExerciseCfg): boolean {
  const eq = exOf(cfg.id)?.eq
  return (eq === 'leverage machine' || eq === 'sled machine' || eq === 'smith machine')
    && unitOf(S) === 'kg' && modeOf(cfg) === 'reps' && resistanceOf(cfg) === 'external'
    && baseWeightFor(S, cfg.id) === 0 && !ownedWeightsFor(S, cfg) && pairsOf(S, POST_STEP) > 0
}

// Both legs use one sled. A corrected pair can disagree: its scalar summary is only the heavier leg.
export function sharedPostWeight({ L, R }: SideSetRow['sides']) {
  return L.w != null && R.w != null && L.w !== R.w ? null : L.w ?? R.w ?? null
}

export const POST_STEP = 1.25
const POST_MAX = 200 // Combined added kg on the supported linked-post machines.
const onPostGrid = (w: unknown): w is number =>
  validLoad(w) && w <= POST_MAX && w % POST_STEP === 0

/**
 * How an exercise's weight is loaded: 'pairs' (a bar or a two-post machine — plates split per
 * side beyond the bar), 'single' (one stack: dip belt, landmine, plate-loaded machine, sled — all
 * of it beyond the base weight), 'balanced' (two linked posts), 'none' (dumbbells, kettlebells, cables, pin machines, bands).
 * The user's own choice in S.loadKind (loadKindOf) wins; otherwise bar equipment → pairs,
 * body-weight and "weighted" exercises and sleds → single (the added load is what you hang on),
 * the rest → none.
 * A band's "weight" is its tension, not plates, so bands are none even though isBw counts them.
 */
export function loadKindFor(S: PlateState, cfgOrId: string | ExerciseCfg | null | undefined): LoadKind {
  const cfg = typeof cfgOrId === 'string' ? { id: cfgOrId } : (cfgOrId || {})
  const ex = exOf(cfg.id)
  const own = loadKindOf(S?.loadKind?.[cfg.id!])
  if (own && (own !== 'balanced' || canBalance(S, cfg))) return own
  if (usesBar(ex)) return 'pairs'
  if (ex?.eq === 'band' || ex?.eq === 'resistance band') return 'none'
  if (SINGLE_EQ.has(ex?.eq) || isBw(cfg)) return 'single'
  return 'none'
}

/**
 * The weight that is there before any plate goes on, in the profile unit: the bar for bar
 * exercises (S.barWeights override, 0 = "no bar", else your bar for the type in S.barDefaults,
 * else the built-in), the explicit override for anything else (a sled's own weight), 0 otherwise.
 */
export function baseWeightFor(S: PlateState, exOrId: ExOrId): number {
  const ex = exOf(exOrId)
  if (!ex) return 0
  const own = S?.barWeights?.[ex.id]
  if (typeof own === 'number' && own >= 0) return own
  return barTypeWeight(S, ex.eq) ?? 0
}

/**
 * The load line for one set row: null when there is nothing to load (kind none, no weight);
 * { barOnly: true } when the weight is at or below the base; otherwise the stack for the
 * per-side (pairs) or total (single) load plus what is missing from the inventory.
 *   → { kind, perSide, plates, missing, barOnly }
 */
export function rowLoad(kind: string | null | undefined, weight: unknown, base: unknown, inv: PlateInventory | null | undefined): RowLoad | null {
  if (kind === 'balanced') {
    if (base !== 0 || !onPostGrid(weight) || !weight) return null
    // Balance first, giving the spare step to the right. Counts enable standard sizes, not stock limits.
    const perSide = Math.floor(weight / POST_STEP / 2) * POST_STEP
    const stock = (inv || []).filter(({ w, n }) => n > 0 && PLATE_SIZES.kg.includes(w) && !UNCOMMON.kg.has(w))
      .map(({ w }) => ({ w, n: Math.floor((weight - perSide) / w) }))
    const left = plateStack(perSide, stock, true), right = plateStack(weight - perSide, stock, true)
    if (left.missing || right.missing) return null
    return { kind, barOnly: false, perSide, plates: left.plates, rightPlates: right.plates, missing: 0 }
  }
  if (kind !== 'pairs' && kind !== 'single') return null
  const w = num(weight)
  if (!(w > 0)) return null
  const b = Math.max(0, num(base))
  // Under the bar is not "bar only": a weight no bar this heavy can show, which usually means the
  // log counts the plates without the bar (Discord, 2026-11-04). `bar` names it for the line.
  if (w <= b) return { kind, barOnly: true, ...(w < b ? { underBar: true, bar: b } : {}), perSide: 0, plates: [], missing: 0 }
  const perSide = Math.round(((w - b) / (kind === 'pairs' ? 2 : 1)) * 100) / 100
  // The inventory counts pairs. A bar takes one plate of a pair per side; a single stack can
  // take both, so one pair of 20s is two 20s on a sled, not one.
  const stock = kind === 'single' ? (inv || []).map(p => ({ ...p, n: p.n * 2 })) : inv
  const { plates, missing } = plateStack(perSide, stock)
  return { kind, barOnly: false, perSide, plates, missing }
}

const sameStack = (a: number[] = [], b: number[] = []) => a.length === b.length && a.every((w, i) => w === b[i])

/** Two rows load the same when their stacks match, both are (or are not) bar-only, and the same amount is missing. */
export const sameLoad = (a: RowLoad | null | undefined, b: RowLoad | null | undefined): boolean =>
  !!a && !!b && a.barOnly === b.barOnly && !!a.underBar === !!b.underBar && a.missing === b.missing
  && sameStack(a.plates, b.plates) && sameStack(a.rightPlates, b.rightPlates)

/**
 * Where a drop-set's next weight may land (lib/workout-model.js nextDropWeight): on the dumbbells
 * this profile owns for a dumbbell lift, on the plates
 * this profile owns when it has counted them and the exercise is plate-loaded — the heaviest load
 * at or below the drop that those plates make — else on the exercise's own weight step. A drop
 * rounded to .5 read 48.5 kg on a bar that loads in 2.5s (QA 1.3.9).
 */
export function dropGrid(S: PlateState, cfg: ExerciseCfg | null | undefined): DropGrid {
  // A dumbbell lift with the bells you own listed (issue #376) drops to the heaviest one at or
  // under the drop: a 20% drop from 21 kg is 16.8, and the rack holds a 15.
  const owned = ownedWeightsFor(S, cfg)
  if (owned) return w => ownedFloor(owned, w)
  const kind = loadKindFor(S, cfg)
  if (kind === 'balanced') return POST_STEP
  if (ownsPlates(S) && (kind === 'pairs' || kind === 'single')) {
    const base = baseWeightFor(S, cfg?.id)
    const inv = inventoryFor(S)
    const per = kind === 'pairs' ? 2 : 1
    return (w: number) => {
      if (w <= base) return base > 0 ? base : w
      const { perSide, missing } = rowLoad(kind, w, base, inv)!
      return base + per * Math.max(0, perSide - missing)
    }
  }
  return weightIncrement(cfg, S?.unit === 'lb' ? 'lb' : 'kg')
}

// The places a step needs: one at least, three at most. A 0.25 kg step lands on .25 and .75,
// which one place stored as .3 and .8; a 0.1 step multiplied out leaves float dust
// (52.300000000000004) that this rounds away.
export const stepPlaces = (step: unknown): number => {
  const s = String(Number(step) || 0)
  const i = s.indexOf('.')
  return i < 0 || /e/i.test(s) ? 1 : Math.min(3, Math.max(1, s.length - i - 1))
}
export const roundToStep = (v: number, step: unknown): number => { const p = 10 ** stepPlaces(step); return Math.round(v * p) / p + 0 }
// Snap to a loadable multiple of the step. Manual weight controls use this same normalization
// so fractional increments produce the same number as automatic progression.
export function snapWeight(v: number, step: number): number {
  if (!(step > 0)) return Math.round(v * 10) / 10
  return roundToStep(Math.round(v / step) * step, step)
}
// A tap moves by one step. Snapping to the grid keeps the number identical to what progression
// would prescribe (61.3 → 62.5 with a 1.25 step, not 62.55) — but only when the current value
// already sits on that grid; from 62.5 with a 5 kg step a tap gives 67.5, not 70.
// Add `step` to a weight the way a stepper tap does: from a weight that sits on the increment's
// grid the sum is snapped to it, from one off the grid the step is simply added. Progression
// uses the same rule (issue #175): a sled logged as 397 lb — its own weight plus plates — with
// a 10 lb step goes to 407, not to the grid's 410.
export function addStep(w: number | string | null | undefined, step: number, inc: number): number {
  const v = +w! || 0
  // "On the grid" within a tenth (61.3 is 61.25 as one place stored it), or within a quarter of a
  // step finer than 0.4: with a 0.1 step everything is within a tenth of the grid.
  const onGrid = inc > 0 && Math.abs(v - Math.round(v / inc) * inc) <= Math.min(0.1, inc / 4) + 1e-9
  const next = v + step
  return Math.max(0, onGrid ? snapWeight(next, inc) : roundToStep(next, Math.abs(step) || inc))
}
export function stepWeight(value: unknown, step: number, direction: number): number {
  const v = Number(value) || 0
  return addStep(v, direction * step, step)
}

// Bounded sums in the same quarter units as plateStack. Only a configured inventory
// limits entry. The standard display plates say nothing about what the gym owns.
function plateWeights(S: PlateState, cfg: ExerciseCfg): number[] | null {
  if (!ownsPlates(S)) return null
  const kind = loadKindFor(S, cfg)
  if (kind === 'none') return null
  const base = baseWeightFor(S, cfg.id)
  const sums = new Set([0])
  for (const { w, n } of inventoryFor(S)) {
    if (!isPlateSize(w) || !Number.isSafeInteger(n)) continue
    const unit = q(w) * (kind === 'pairs' ? 2 : 1)
    const count = kind === 'pairs' ? n : 2 * n
    const before = [...sums]
    for (const v of before) {
      // Same upper bound as a physical stack. A malformed synced count must not
      // allocate an unbounded list on the phone.
      for (let i = 1; i <= count && v + i * unit < 10000 * Q; i++) sums.add(v + i * unit)
    }
  }
  return [...sums].sort((a, b) => a - b).map(v => Math.round((base + v / Q) * 1000) / 1000)
}

/** The meaning of the input at Start, independent of how plates are split. */
export function loadBasisFor(S: PlateState, cfg: ExerciseCfg): LoadBasis | undefined {
  if (helps(resistanceOf(cfg))) return 'assistance'
  const eq = exOf(cfg.id)?.eq
  if (eq === 'dumbbell') return bellsIn(cfg) === 2 && dbLoadFor(S, cfg) === 'total' ? 'total' : 'each'
  if (eq === 'weighted' || isBw(cfg)) return 'added'
  if (loadKindFor(S, cfg) !== 'none') return baseWeightFor(S, cfg.id) > 0 ? 'system' : 'plates'
  if (STACK_EQ.has(eq)) return cfg.side ? 'side' : 'total'
}

export const canTimeLoad = (cfg: ExerciseCfg) => modeOf(cfg) === 'time' && loadBasisFor(undefined, cfg) === 'added'

/** Amounts as entered. Direction here is numerical: less help means harder. */
export function loadChoices(S: PlateState, cfg: ExerciseCfg, mass?: number | null) {
  const kind = resistanceOf(cfg), assisted = helps(kind)
  if (kind === 'assisted' && mass === undefined && S) mass = massAt(S)
  const limit = kind === 'assisted' && mass && mass > 0 ? mass : Infinity
  const timed = modeOf(cfg) === 'time'
  const timeLoad = cfg.prog === 'time-load' && canTimeLoad(cfg)
  const balanced = !timeLoad && loadKindFor(S, cfg) === 'balanced'
  const inc = balanced ? POST_STEP : timed ? defaultIncrement(cfg.id, S?.unit) : weightIncrement(cfg, S?.unit)
  const inventory = timeLoad ? cleanWeights(cfg.timeLoadWeights, true)
    : balanced ? null : ownedWeightsFor(S, cfg) ?? plateWeights(S, cfg)
  // A timed hold can be performed without the optional weight.
  const list = inventory && timed && !assisted && inventory[0] !== 0 ? [0, ...inventory]
    : inventory && limit !== Infinity ? inventory.filter(w => w < limit) : inventory
  const error = (w: unknown) => w == null ? 'missing' : !validLoad(w) || (balanced && !onPostGrid(w)) ? 'load'
    : w >= limit ? 'assistance' : list && !list.includes(w) ? 'load' : undefined
  const valid = (w: unknown): w is number => !error(w)
  const step = (w: number | null | undefined, dir: number, pick?: LoadChoice) => {
    if (!validLoad(w)) return list ? list[0] ?? null : dir > 0 && inc < limit ? inc : 0
    const next = list ? dir > 0 ? ownedUp(list, w) : ownedDown(list, w) : stepWeight(w, inc, dir)
    if (pick) {
      pick.choice = valid(next) && next !== w ? 'step' : dir > 0 ? 'maximum' : 'minimum'
      if (!list) pick.inc = inc
    }
    return valid(next) ? next : valid(w) ? w : null
  }
  // An estimate can round either way. An earned change must take at least one
  // available step in its direction. Ties prefer the smaller change.
  const nearest = (ideal: number, from?: number, direction = 0, pick?: LoadChoice): number | null => {
    if (!Number.isFinite(ideal)) return null
    if (pick) {
      pick.target = ideal
      pick.choice = direction ? 'direction' : list ? 'nearest' : 'grid'
      if (!list) pick.inc = inc
    }
    const anchor = from ?? 0
    let candidates = list
    if (!candidates) {
      const capped = Math.max(0, Math.min(ideal, balanced ? POST_MAX : limit))
      const first = direction ? step(anchor, direction) : null
      if (first == null) {
        let w = snapWeight(capped, inc)
        if (w >= limit) w = stepWeight(w, inc, -1)
        return valid(w) ? w : valid(from) ? from : null
      }
      // The first tap can round a manual load close enough for the second to snap.
      // Jump by whole increments from there, keeping both sides of the target.
      const second = stepWeight(first, inc, direction)
      const count = Math.max(0, Math.ceil((capped - second) * direction / inc - 1e-9) - 1)
      const before = roundToStep(second + direction * count * inc, inc)
      candidates = [first, before, stepWeight(before, inc, direction)].filter(valid)
    }
    let best: number | null = null
    for (const w of candidates) {
      if (direction && (w - anchor) * direction <= 0) continue
      const diff = Math.abs(w - ideal) - Math.abs((best ?? Infinity) - ideal)
      const wins = best == null || diff < -1e-9 || (Math.abs(diff) < 1e-9 && Math.abs(w - anchor) < Math.abs(best - anchor))
      if (pick && best != null && w !== best) {
        if (Math.abs(diff) < 1e-9) pick.tie = wins ? best : w
        else if (wins) delete pick.tie
      }
      if (wins) best = w
    }
    if (pick && best == null && direction) pick.choice = direction > 0 ? 'maximum' : 'minimum'
    return best ?? (valid(from) ? from : direction > 0 ? candidates.at(-1) : candidates[0]) ?? null
  }
  const conservative = (w: number, pick?: LoadChoice) => {
    if (valid(w)) return w
    if (balanced) return null
    if (pick) { pick.target = w; pick.choice = assisted ? 'up' : 'down' }
    return assisted ? ownedUp(list, w) : ownedDown(list, w)
  }
  const suggested = (w: number, pick?: LoadChoice) => conservative(w, pick) ?? (balanced ? null : nearest(w, undefined, 0, pick))
  const ramp = list ? { weights: list, unit: unitOf(S) } : (limit === Infinity ? inc : (x: number) =>
    roundToStep(Math.min(Math.ceil(limit / inc) - 1, Math.max(1, Math.ceil(x / inc - 1e-9))) * inc, inc))
  const floor = assisted ? list ? list[0] : 0 : undefined
  return { list, balanced, inc, ramp, floor, valid, error, step, nearest, conservative, suggested }
}
