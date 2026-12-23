import type { Entry, SetRow, WeightUnit } from '../types/model.ts'
import type { LoadBasis, LoadChoice, LoadReason, Observation, ProgPolicy } from '../types/training.ts'
import { dateLocale, t, tn, tnf } from './i18n-core.ts'
import { fmtDate, fmtPlate } from './format.ts'
import { isoRun } from './bidi.js'
import { effectiveLoad } from './nuzzo.ts'
import { roundRecommendation } from './dumbbells.ts'
import { floorCapHint } from './adp.ts'
import { POLICY_NAME } from './progression.ts'
import { ownExerciseRest } from './supersetFlow.js'
import { WEIGHT_ORIGIN_MANUAL } from './workout-model.ts'

const join = (...values: (string | undefined | false)[]) => values.filter(Boolean).join(' · ')
const reps = (n: number) => tnf('{0} rep', '{0} reps', n, isoRun(fmtPlate(n)))
const date = (d?: string) => d && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) ? fmtDate(d, false, true) : t('Last workout')
const signed = (n: number) => isoRun((n > 0 ? '+' : '') + fmtPlate(n) + '%')
const usable = (a?: Observation) => !!a && Number.isFinite(a.w) && a.w >= 0 && Number.isInteger(a.r) && a.r > 0 &&
  Number.isInteger(a.set) && a.set > 0 && (a.side == null || a.side === 'L' || a.side === 'R')
const validChoice = (c: LoadChoice & { selected: number | null }) =>
  (c.selected === null || Number.isFinite(c.selected)) && (c.target == null || Number.isFinite(c.target))

// Keep sub-hundredth targets visible without exposing floating-point noise.
const precise = (n: number) => n.toLocaleString(dateLocale(), { maximumFractionDigits: 8 })
const frozenMass = (mass?: number) => mass != null && Number.isFinite(mass) && mass > 0 ? mass : null
const hundredths = (n: number) => n.toLocaleString(dateLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function amount(n: number, basis: LoadBasis | undefined, unit: WeightUnit, format = fmtPlate) {
  const value = isoRun(format(n) + ' ' + unit)
  switch (basis) {
    case 'assistance': return t('{0} of assistance', value)
    case 'each': return t('{0} per dumbbell', value)
    case 'side': return t('{0} per side', value)
    case 'total': return t('{0} total', value)
    case 'added': return t('{0} added', value)
    case 'plates': return t('{0} of added plates in total', value)
    case 'system': return t('{0} including the base', value)
    default: return value
  }
}

function adjustment(choice: LoadChoice['choice'], selected: string) {
  switch (choice) {
    case 'direction': return t('{0} is closest in the required direction.', selected)
    case 'nearest': return t('{0} is the closest available.', selected)
    case 'minimum': return t('{0} is the minimum available.', selected)
    case 'maximum': return t('{0} is the maximum available.', selected)
    case 'unavailableBar': return t('The bar minimum ({0}) is missing from your weight list.', selected)
    case 'down': return t('{0} is the next available value below the target.', selected)
    case 'up': return t('{0} is the next available value above the target.', selected)
    case 'lighter': return t('{0} is the closest lighter option.', selected)
    case 'epley': return t('{0} gives the closest strength estimate.', selected)
    case 'grid': return t('The weight step gives {0}.', selected)
    case 'step': return t('One available step gives {0}.', selected)
    default: return t('Recommended {0}.', selected)
  }
}

function nativeRule(r: Extract<LoadReason, { kind: 'native' }>, hide: boolean, entry: Entry, unit: WeightUnit) {
  switch (r.rule) {
    case 'restart': return t('New plan, keeping the previous load.')
    case 'pending': return t('Keep this load until every set meets its goal.')
    case 'double': return hide ? t('Every set met its goal.') : t('The last set reached twice the target and earned a double step.')
    case 'all': return t('Every set met its goal.')
    case 'density': return t('Every set met its goal at the shortest rest.')
    case 'shorter':
      if (ownExerciseRest(entry.target) === 0) return join(t('Every set met its goal.'), t('No timer'))
      return r.before != null && r.rest != null && t('Every set clean. Same weight with {0}s less rest: {1}s.', r.before - r.rest, r.rest)
    case 'longer': return r.stalls != null && r.rest != null && t('Stuck for {0} sessions. Same weight with more rest: {1}s.', r.stalls, r.rest)
    case 'lastReps': return hide || !r.reps ? t('Build reps at the same weight.') : t('Same weight, aim for {0} reps on the last set.', r.reps)
    case 'reps':
      if (hide || !r.reps) return t('Build reps at the same weight.')
      if (r.policy === 'steady' && r.ok) return t('Every set hit {0}. Same weight, {1} reps this time.', r.goal, r.reps)
      return r.policy === 'triple' ? t('Same weight, aim for {0} reps in every set.', r.reps) : t('Same weight, aim for {0} reps this time.', r.reps)
    case 'sets': return t('Add a set at the same weight.')
    case 'body': return r.ok ? t('No weight to enter. Just log the reps.') : t('Keep this load until every set meets its goal.')
    case 'bodyLimit': return join(t('Every set met its goal.'), t('You’ve reached the set limit. Add weight or try a harder variation.'))
    case 'ladderNext': return join(t('Every set met its goal.'), t('You’re ready for the next rung.'))
    case 'ladderTop': return join(t('Every set met its goal.'), t('No higher rung is available.'))
    case 'ladder':
      if (!r.ok) return t('Keep this load until every set meets its goal.')
      return !hide && r.reps && r.reps > r.goal ? t('Every set hit {0}. Same weight, {1} reps this time.', r.goal, r.reps)
        : t('The ladder changes reps or exercises, keeping the load.')
    case 'deload':
    case 'epley': {
      const reason = r.choice !== 'hold' ? t('Progress stalled. Reduce the effort for this session.')
        : entry.loadBasis === 'plates' ? t('No lighter load above {0} is available for a deload.', amount(0, undefined, unit))
          : t('No lighter step is available.')
      return join(reason, !!r.stalls && tn('{0} session', '{0} sessions', r.stalls))
    }
    case 'limit': return t('No heavier option is available.')
    case 'undulating': return t('Based on your best recent strength estimate.')
  }
}

type Layout = { sources?: number; resultStart?: number; result?: string; formula?: number; trend?: 'up' | 'down' | 'same' }

/** Render only frozen decision facts. Hide conceals prescribed reps, not weight arithmetic. */
export function loadExplanation(entry: Entry, row: SetRow, hideSuggestedReps: boolean, unit: WeightUnit = 'kg', layout?: Layout): string[] {
  const r = row.loadReason
  const hide = hideSuggestedReps && !entry.deload
  const weight = (n: number) => amount(n, entry.loadBasis, unit)
  const count = (n: number) => entry.target?.side ? t('{0} total', reps(n)) : reps(n)
  const unavailable = t('The reason for this weight is unavailable.')
  if (row.weightOrigin === WEIGHT_ORIGIN_MANUAL && row.w == null) return [unavailable]
  const manual = row.weightOrigin === WEIGHT_ORIGIN_MANUAL && Number.isFinite(row.w)
  const lines: string[] = []
  let formula: number | undefined
  const source = (...parts: string[]) => {
    lines.push(...parts)
    if (layout) layout.sources = lines.length
  }
  if (manual) source(t('You entered {0} manually.', weight(row.w!)))
  if (!r || !validChoice(r) || (r.kind === 'fallback' && !usable(r))) return manual ? lines : [unavailable]
  if ((r.kind === 'native' || r.kind === 'ramp' || r.kind === 'lighter' || r.kind === 'last' || r.kind === 'weekly') &&
      !Number.isFinite(r.w)) return manual ? lines : [unavailable]
  const selected = r.selected == null ? '' : weight(r.selected)
  if (manual) {
    if (!selected || (r.kind === 'optional' && r.selected === 0)) return lines
    if (r.kind !== 'last' || r.left == null || r.right == null) source(t('The original suggestion was {0}.', selected))
  }
  const evidence = (a: Observation, live = false) => {
    const source = join(live ? t('This workout') : date(a.d), t('Set {0}', a.set))
    if (r.kind === 'fallback' && entry.target?.side) return join(source, weight(a.w))
    return join(source, a.side && join(t('Weaker side'), a.side === 'L' ? t('Left') : t('Right')), weight(a.w) + ' × ' + reps(a.r))
  }
  const hidden = hide && (r.kind === 'adp' || r.kind === 'native' || r.kind === 'estimate')
  const limit = r.choice === 'minimum' || r.choice === 'maximum'
  const raw = r.target == null ? selected : weight(r.target)
  let previous = r.kind === 'adp' ? r.source?.w : 'w' in r ? r.w : r.target
  if (r.kind === 'last' && (r.left || r.right)) {
    if (!r.left || !r.right || !validChoice(r.left) || !validChoice(r.right) ||
        r.left.selected == null || r.right.selected == null) return [...lines, unavailable]
    const side = (label: string, c: LoadChoice & { selected: number }) => join(label, weight(c.target ?? c.selected),
      manual && t('The original suggestion was {0}.', weight(c.selected)),
      c.target != null && c.target !== c.selected && adjustment(c.choice, weight(c.selected)))
    return [...lines, join(date(r.d), r.set ? t('Set {0}', r.set) : t('Warm-up')), side(t('Left'), r.left), side(t('Right'), r.right)]
  }
  if (!selected) {
    if (r.kind === 'missing' && r.cause === 'history') return [t('No earlier usable result. Enter the weight you used.')]
    if (r.kind === 'missing' && r.cause === 'work') return [t('The working weight is missing.')]
    if (r.kind === 'inherit') {
      if (r.target != null && r.choice) return [t('No suitable weight is available.')]
      const blank = r.target == null && !r.choice && Number.isSafeInteger(r.set) && r.set > 0
      return [blank ? t('The weight for set {0} is blank.', r.set) : unavailable]
    }
    if (r.kind === 'fallback') {
      if (r.massMissing) lines.push(t('Body weight unavailable'))
      return [...lines, evidence(r), t('No available option is as easy or easier.')]
    }
    return [r.kind === 'missing' && r.cause !== 'equipment' ? unavailable : t('No suitable weight is available.')]
  }

  switch (r.kind) {
    case 'time-load': {
      if (!Array.isArray(r.why) || typeof r.why[0] !== 'string' || !Number.isSafeInteger(r.sec) || r.sec <= 0) return [...lines, unavailable]
      const p = r.prior
      if (p) {
        if (!Number.isFinite(p.w) || p.w < 0 || !Number.isSafeInteger(p.sec) || p.sec <= 0) return [...lines, unavailable]
        const hold = join(weight(p.w), t('{0}s hold', (p.met ? '≥ ' : '') + p.sec))
        source(join(date(p.d), p.met ? hold : t('Target {0}', hold)))
      }
      lines.push(t(...r.why), t('Target {0}', join(selected, t('{0}s hold', r.sec))))
      break
    }
    case 'plan': source(t('Your plan specified {0}.', raw)); break
    case 'session': source(join(t('This workout'), t('Target {0}', raw))); break
    case 'confirmed': source(t('You previously confirmed {0}.', raw)); break
    case 'optional':
    case 'body': lines.push(t('No extra weight was prescribed.')); break
    case 'bar': return [...lines, join(t('Bar only'), selected)]
    case 'inherit':
      if (!(r.set > 0)) return [...lines, unavailable]
      lines.push(t('Copied the manual entry from set {0}.', r.set), raw)
      break
    case 'last': source(join(date(r.d), r.set ? t('Set {0}', r.set) : t('Warm-up'), raw, r.r ? reps(r.r) : undefined)); break
    case 'weekly': source(join(date(r.d), weight(r.w))); lines.push(t('Deload week keeps the previous load.')); break
    case 'fallback':
      if (r.massMissing) lines.push(t('Body weight unavailable'))
      source(evidence(r)); lines.push(t('Use the latest load or an easier option.'))
      break
    case 'lighter':
      if (!Number.isFinite(r.pct)) return [...lines, unavailable]
      lines.push(join(t('Lighter workout'), weight(r.w), signed(r.pct), t('Target {0}', raw)))
      break
    case 'ramp':
      previous = r.loggedFrom
      if (previous != null && previous !== r.from) lines.push(join(t('Previous set'), weight(previous)))
      if (r.workLimit && r.from != null && Number.isFinite(r.from)) {
        if (manual || (r.inverse && previous !== r.from)) lines.push(join(t('Work sets'), weight(r.w)))
        else lines.push(t('The last warm-up used {0}. Match the work sets at {1} to avoid a harder warm-up.', weight(r.from), weight(r.w)))
        break
      }
      if (r.pct != null && Number.isFinite(r.pct)) {
        if (manual) lines.push(r.inverse ? weight(r.w) + ' ' + signed(100 - r.pct) : isoRun(fmtPlate(r.pct) + '%') + ' × ' + weight(r.w))
        else lines.push(r.inverse
          ? t('For a {0}% warm-up, add {1}% more help to {2}.', r.pct, 100 - r.pct, weight(r.w))
          : t('Warm up with {0}% of your working weight of {1}.', r.pct, weight(r.w)))
      } else if (r.from != null && Number.isFinite(r.from)) lines.push(r.target == null ? join(t('Work sets'), weight(r.w)) :
        t('Halfway from {0} to the working weight of {1}.', weight(r.from), weight(r.w)))
      else return [...lines, unavailable]
      if (!manual) lines.push(t('Target {0}', raw))
      else if (raw !== selected) lines.push(raw)
      break
    case 'estimate':
      if (!Array.isArray(r.inputs) || !r.inputs.length || r.inputs.length > 3 || !(r.midpoint > 0) ||
          !r.inputs.every(usable)) return [...lines, unavailable]
      // Only a pin below the lowest contributing pin reduces assistance for every input.
      previous = Math.min(...r.inputs.map(a => a.w))
      source(...r.inputs.map(a => evidence(a)))
      {
        const rounded = r.target != null && Number.isFinite(r.estimate) && Math.abs(r.estimate - r.target) > 1e-8 &&
          roundRecommendation(r.estimate, unit) === r.target
        const estimate = rounded ? amount(r.estimate, entry.loadBasis, unit, precise) : raw
        lines.push(join(r.inputs.length > 1 && t('Median'), hidden ? join(t('Estimate'), estimate) :
          t('Estimated {0} for the middle of the range ({1}).', estimate, reps(r.midpoint))))
        if (rounded) lines.push(t('Rounded to {0}', amount(r.target!, entry.loadBasis, unit, hundredths)))
      }
      break
    case 'adp': {
      const a = r.source
      if (!usable(a) || !(r.min > 0 && r.max >= r.min)) return [...lines, unavailable]
      const below = a.r < r.min, above = a.r > r.max
      const earned = a.r === r.max && a.d != null
      source(evidence(a, a.d == null))
      lines.push(join(below ? t('below range') : above ? t('above range') :
        !hidden && earned ? t('Top of the range') : t('in range'), !hidden && t('Target {0}', r.min === r.max ? reps(r.min) : isoRun(r.min + '–' + r.max))))
      if (r.massMissing) lines.push(t('Body weight unavailable'))
      if (r.change != null && Number.isFinite(r.change)) {
        const change = r.capped ? t('Change capped at {0}', signed(r.change * 100)) : t('Resistance change {0}', signed(r.change * 100))
        const help = entry.loadBasis === 'assistance'
        const usesMass = r.mass != null || help || entry.loadBasis === 'added'
        const mass = frozenMass(r.mass)
        const base = usesMass ? effectiveLoad(help ? 'assisted' : 'weighted', a.w, mass) : a.w
        const factor = 1 + r.change
        const target = usesMass ? r.rawEntered : a.w * factor
        // Older reasons (or a subsequently reselected opening) may only prove the equipment target.
        if (base != null && target != null && Number.isFinite(target) && r.target === roundRecommendation(target, unit)) {
          const kg = (n: number) => amount(n, undefined, unit, precise)
          if (usesMass && mass != null) lines.push(join(t('Body weight') + ': ' + kg(mass),
            t('Resistance') + ': ' + isoRun(kg(mass) + (help ? ' − ' : ' + ') + kg(a.w) + ' = ' + kg(base))))
          formula = lines.length
          lines.push(join(change, isoRun(kg(base) + ' × ' + precise(factor) + ' = ' + kg(base * factor))))
          if (usesMass && mass != null) lines.push(isoRun((help ? kg(mass) + ' − ' + kg(base * factor) :
            kg(base * factor) + ' − ' + kg(mass)) + ' = ' + amount(target, help ? 'assistance' : 'added', unit, precise)))
          if (Math.abs(target - r.target) > 1e-8) lines.push(t('Rounded to {0}', amount(r.target!, entry.loadBasis, unit, hundredths)))
        } else lines.push(join(change, r.target != null && t('Target {0}', raw)))
        if (r.target === r.selected && !limit) lines.push(t('The calculated weight is available exactly.'))
        else if (limit && raw === selected) lines.push(adjustment(r.choice, selected))
      } else if (r.choice === 'step' || limit) lines.push(adjustment(r.choice, selected))
      else {
        const help = entry.loadBasis === 'assistance' && a.d != null
        const prior = help ? effectiveLoad('assisted', a.w, frozenMass(r.mass)) : null
        if (prior != null && r.sessionMass != null && r.mass !== r.sessionMass) {
          const kg = (n: number) => amount(n, undefined, unit, precise)
          lines.push(join(t('Resistance') + ': ' + isoRun(kg(r.mass!) + ' − ' + kg(a.w) + ' = ' + kg(prior))))
        }
        lines.push(raw !== selected ? t('Target {0}', raw) : help ? t('Recommended {0}.', raw) : t('Keep the same load of {0}.', raw))
      }
      if (r.floorGoal && r.floorSets) {
        const check = r.floorCheck
        if (check && !hidden) lines.push(join(tn('{0} set', '{0} sets', check.sets) + ' × ' + reps(check.goal),
          check.met ? t('Every set met its goal.') : t('Keep this load until every set meets its goal.')))
        if (!r.harderVariation) lines.push(join(t('At minimum assistance, progress with reps or sets.'),
          !hidden && tn('{0} set', '{0} sets', r.floorSets) + ' × ' + reps(r.floorGoal)))
        else if (!hidden) lines.push(t(...floorCapHint(r.floorSets, r.floorGoal, entry.target)))
      }
      break
    }
    case 'native': {
      const policy = Object.hasOwn(POLICY_NAME, r.policy) && POLICY_NAME[r.policy as ProgPolicy]
      const rule = nativeRule(r, hide, entry, unit)
      if (!rule) return [...lines, unavailable]
      source(join(policy && t(policy), date(r.d), weight(r.w)))
      if (!hidden && r.rule !== 'restart') {
        if (r.missed) lines.push(join(t('Set {0}', r.missed.set), !!r.missed.r && count(r.missed.r)))
        lines.push(join(r.goal > 0 && r.rule !== 'undulating' && t('Target {0}', join(r.base != null && weight(r.base), count(r.goal))),
          !!r.low && join(t('Lowest rep count'), count(r.low)), !!r.last && join(t('Last set'), count(r.last))))
        if (r.max != null) lines.push(join(r.rule === 'epley' ? t('Epley 1RM target') : t('Estimated 1RM'), weight(r.max), r.reps != null && count(r.reps)))
      }
      lines.push(rule)
      if (!hidden && r.rule === 'sets' && r.sets) lines.push(join(tn('{0} set', '{0} sets', r.sets), r.policy === 'triple' && t('Last set'), r.reps != null && count(r.reps)))
      if (r.rule === 'density' && r.rest != null) lines.push(join(t('Rest'), isoRun(r.rest + ' s')))
      if (r.factor && r.target != null) {
        lines.push(join(r.rule === 'epley' && t('Epley 1RM target'), signed((r.factor - 1) * 100),
          !hidden && r.rule === 'epley' && r.max != null && amount(r.max, undefined, unit)), t('Target {0}', raw))
      } else if (limit && raw === selected) lines.push(adjustment(r.choice, selected))
      else if (r.choice === 'step' && r.rule !== 'double') lines.push(adjustment(r.choice, selected))
      else lines.push(raw !== selected ? t('Target {0}', raw) : t('Recommended {0}.', selected))
      break
    }
    default: return [unavailable]
  }
  const kind = entry.loadBasis === 'assistance' ? 'assisted' : entry.loadBasis === 'added' ? 'weighted' : null
  const historical = r.kind === 'adp' ? r.source.d != null :
    r.kind === 'native' || r.kind === 'estimate' || r.kind === 'fallback' || r.kind === 'last' || r.kind === 'weekly'
  const before = kind && historical && r.kind === 'adp' ? effectiveLoad(kind, r.source.w, frozenMass(r.mass)) : null
  const after = kind && historical && r.kind === 'adp' ? effectiveLoad(kind, r.selected!, frozenMass(r.sessionMass)) : null
  if (layout) {
    layout.resultStart = lines.filter(Boolean).length
    if (!manual && !(r.selected === 0 && (r.kind === 'body' || r.kind === 'optional'))) layout.result = selected
    // A legacy percentage on help/added plates can lack its effective-resistance basis.
    const missingBasis = r.kind === 'adp' && (r.massMissing || (r.change != null && r.mass == null &&
      (entry.loadBasis === 'assistance' || entry.loadBasis === 'added')))
    const previousLoad = r.kind === 'adp' && !missingBasis ? r.source.w : r.kind === 'native' ? r.w : null
    if (!manual && previousLoad != null && r.selected != null) {
      const delta = kind && historical ? (before != null && after != null ? after - before : null) :
        (r.selected - previousLoad) * (kind === 'assisted' ? -1 : 1)
      if (delta != null) {
        layout.trend = Math.abs(delta) < 1e-8 ? 'same' : delta > 0 ? 'up' : 'down'
        // A proposed +4% isn't progression if today's realized resistance stayed the same or fell.
        if (layout.trend !== 'same' && r.kind === 'adp' && r.change && Math.sign(delta) === Math.sign(r.change)) layout.formula = formula
      }
    }
  }
  if (r.kind === 'adp' && after != null && before != null && r.mass !== r.sessionMass && !manual) {
    const kg = (n: number) => amount(n, undefined, unit, precise)
    lines.push(join(t('This workout'), t('Resistance') + ': ' + isoRun(kg(r.sessionMass!) +
      (kind === 'assisted' ? ' − ' : ' + ') + kg(r.selected!) + ' = ' + kg(after))))
  }
  if (r.inc && (raw !== selected || r.choice === 'step' || r.kind === 'native')) lines.push(join(t('Weight step'), amount(r.inc, undefined, unit)))
  if (raw !== selected || r.choice === 'unavailableBar') lines.push(adjustment(r.choice, selected))
  if (r.tie != null && (raw !== selected || r.choice === 'epley')) {
    const other = weight(r.tie)
    if (r.choice === 'epley' && r.tieReps != null) {
      lines.push(t('{0} was equally close. The chosen option stays closer to the planned rep count.', hidden ? other : other + ' × ' + count(r.tieReps)))
    } else if (r.choice === 'epley' || (r.choice === 'lighter' && r.kind === 'native' && r.rule === 'deload')) {
      lines.push(t('{0} was equally close. The heavier option won.', other))
    } else if (r.choice === 'direction') lines.push(t('{0} was equally close. The smaller change won.', other))
    else lines.push(t('{0} was equally close. The lower value won.', other))
  }
  const equipmentOnly = historical || (r.kind === 'adp' && r.massMissing)
  if (entry.loadBasis === 'assistance' && previous != null && r.selected! < previous) {
    const high = r.kind === 'estimate' ? Math.max(...r.inputs.map(a => a.w)) : previous
    const reduction = high === previous ? amount(previous - r.selected!, undefined, unit)
      : isoRun(fmtPlate(previous - r.selected!) + '–' + fmtPlate(high - r.selected!) + ' ' + unit)
    lines.push(equipmentOnly ? t('{0} less assistance.', reduction) : t('{0} less assistance makes this set harder.', reduction))
  } else if (r.kind === 'adp' && entry.loadBasis === 'assistance' && previous != null && r.selected! > previous) {
    const difference = amount(r.selected! - previous, undefined, unit)
    lines.push(equipmentOnly ? t('{0} more assistance.', difference) : t('{0} more assistance makes this set easier.', difference))
  } else if (r.kind === 'adp' && historical && kind === 'weighted' && r.selected !== r.source.w) {
    lines.push(isoRun(weight(r.source.w) + ' → ' + selected))
  }
  return lines.filter(Boolean)
}
