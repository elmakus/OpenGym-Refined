// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import RestTimer from '../components/RestTimer.jsx'
import Modals from '../components/Modals.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { withStack } from '../lib/dumbbells.ts'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(async () => ({})), beacon: vi.fn(), IS_ANDROID: true, IS_APPLE: false, BIO: 'PIN' }))
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const row = (w = 30, r = 10, done = false) => ({ w, r, done })
const entry = (id, sets) => ({ id, target: { mode: 'reps', reps: 10, repsMin: 8, sets: sets.length }, sets })
const current = () => useStore.getState().S.active
const click = node => act(() => node.click())
const blur = node => act(() => node.blur())
const wait = ms => act(() => vi.advanceTimersByTime(ms))
const input = (field, i = 0) => host.querySelectorAll('.workout-swipe-card .setrow')[i].querySelector('.' + field + ' input')
const type = (node, value) => act(() => {
  node.focus()
  Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value').set.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
})
const tick = (i = 0) => click(host.querySelectorAll('.workout-swipe-card .setrow [role=checkbox]')[i])
let host, root

function mount(entries = [entry('0585', [row()]), entry('0595', [row(30, 10, true), row()])], options = {}, profileMass) {
  const S = { ...structuredClone(DEF), unit: 'kg', restSec: 90, sound: false, workoutView: 'cards', ...options }
  S.stackWeights = withStack(S, '0585', Array.from({ length: 39 }, (_, i) => 5 + 2.5 * i))
  S.active = { id: 'workout', start: Date.now() - 60000, d: '2026-12-22', name: 'Lower', cur: 0, entries, mass: profileMass }
  useStore.setState({ S, user: profileMass ? { id: `profile-${profileMass}` } : null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<MemoryRouter><Workout /><RestTimer /><Modals /></MemoryRouter>))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Capacitor', { getPlatform: () => 'android' })
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null, countIn: null })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([[70, 'w', '32,5', 32.5, 30], [50, 'r', '11', 11, 10]])(
  'saves the correction to the right exercise before switching cards (%i kg profile, %s)', (mass, key, edit, expected, original) => {
    mount(undefined, { hideSuggestedReps: true }, mass)
    type(input('r'), '10')
    tick()
    expect(useUI.getState().timer?.left).toBe(90)
    const field = input(key)
    type(field, edit)
    expect(current().entries[0].sets[0][key]).toBe(original)
    const atSwitch = []
    const stop = useStore.subscribe(({ S }, before) => {
      if (before.S.active?.cur === 0 && S.active?.cur === 1) atSwitch.push(S.active.entries.map(e => e.sets[0][key]))
    })
    try { wait(91000) } finally { stop() }
    expect(atSwitch).toEqual([[expected, original]])
    click(host.querySelector('#timer .skip'))
    blur(field)
    click(host.querySelector('.whdr-finish'))
    click([...host.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Finish and save')))
    const saved = JSON.parse(localStorage.getItem('gym_state_v1')).workouts.at(-1)
    expect(saved.entries.map(e => [e.id, e.sets[0][key]])).toEqual([['0585', expected], ['0595', original]])
  })

const finishRest = () => wait(91000)
const nav = name => click([...host.querySelectorAll('button')].find(b => b.textContent === name))
const chip = idx => click(host.querySelectorAll('.wchip')[idx])
const facts = (key, i = 0) => current().entries.map(e => e.sets[i]?.[key])
const why = () => {
  click(host.querySelector('.workout-swipe-card .setrow .n'))
  click([...host.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Why this weight?')))
  const close = document.querySelector('.load-popup [aria-label="Close"]')
  expect(document.activeElement).toBe(close)
  return close
}

it.each([
  ['other weight', 'w', '32.5', 32.5, row(50)],
  ['empty weight', 'w', '32.5', 32.5, row(null)],
  ['unavailable 31 kg', 'w', '31', 30, row()],
  ['empty completed weight', 'w', '', 30, row()],
  ['unrevealed next reps', 'r', '11', 11, row()],
  ['zero completed reps', 'r', '0', 10, row()],
  ['blank completed reps', 'r', '', 10, row()],
])('uses normal blur rules at the switch: %s', (_label, key, value, expected, next) => {
  mount([entry('0585', [row()]), entry('0595', [next])], { hideSuggestedReps: true })
  type(input('r'), '10')
  tick()
  const field = input(key)
  type(field, value)
  finishRest()
  expect(current().cur).toBe(1)
  expect(facts(key)).toEqual([expected, next[key]])
  if (key === 'r') expect(input('r').value).toBe('')
  blur(field)
  expect(facts(key)).toEqual([expected, next[key]])
})

it('saves a correction to the second set even when the next card locks its second row', () => {
  mount([entry('0585', [row(30, 10, true), row()]), entry('0595', [row(), row()])])
  tick(1)
  type(input('r', 1), '12')
  finishRest()
  expect(input('r', 1).disabled).toBe(true)
  expect(facts('r', 1)).toEqual([12, 10])
})

it('settles only the edited side; a completed side still locks both weights', () => {
  const sides = w => ({ ...row(w, 20), sides: { L: row(w), R: row(w) } })
  const first = entry('1425', [sides(30)]), second = entry('0585', [row()])
  first.target.side = true
  mount([first, second])
  tick(0)
  expect(input('w', 1).disabled).toBe(true)
  tick(1)
  type(input('r', 1), '11')
  finishRest()
  expect(current().cur).toBe(1)
  expect(current().entries[0].sets[0]).toMatchObject({ r: 21, sides: { L: { r: 10, w: 30 }, R: { r: 11, w: 30 } } })
  expect(current().entries[1].sets).toEqual([row()])
})

it.each([false, true])('manual Next and Prev preserve both cards (already blurred: %s)', alreadyBlurred => {
  mount()
  const field = input('w')
  type(field, '32.5')
  if (alreadyBlurred) blur(field)
  nav('Next')
  expect(facts('w')).toEqual([32.5, 30])
  type(input('r'), '12')
  nav('Prev')
  expect(current().cur).toBe(0)
  expect(facts('r')).toEqual([10, 12])
})

it('only commits when the chip actually changes the visible card', () => {
  mount()
  const field = input('w')
  type(field, '32.5')
  chip(0)
  expect(document.activeElement).toBe(field)
  expect(facts('w')).toEqual([30, 30])
  chip(1)
  expect(current().cur).toBe(1)
  expect(facts('w')).toEqual([32.5, 30])
})

it.each([false, true])('includes a draft parked by Why (dismissed before navigation: %s)', dismissFirst => {
  mount()
  tick()
  const field = input('w')
  type(field, '32.5')
  const close = why()
  expect(facts('w')).toEqual([30, 30])
  if (dismissFirst) {
    click(close)
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('32.5')
    expect(facts('w')).toEqual([30, 30])
  }
  finishRest()
  expect(document.querySelector('.load-popup')).toBeNull()
  expect(facts('w')).toEqual([32.5, 30])
})

it.each(['off', 'zero', 'skip', 'between sets'])('does not force a draft when no card moves: %s', reason => {
  mount([entry('0585', reason === 'between sets' ? [row(), row()] : [row()]), entry('0595', [row()])],
    { autoNextExercise: reason !== 'off', nextRestSec: reason === 'zero' ? 0 : 90 })
  tick()
  const field = input('w')
  type(field, '32.5')
  if (reason === 'skip') click(host.querySelector('#timer .skip'))
  finishRest()
  expect(current().cur).toBe(0)
  expect(facts('w')).toEqual([30, 30])
  blur(field)
  expect(facts('w')).toEqual([32.5, 30])
})

it('does not replay an already committed edit when a swipe lands', () => {
  mount()
  const field = input('w')
  type(field, '32.5')
  blur(field)
  const surface = host.querySelector('.workout-swipe-surface')
  const finger = (name, x) => act(() => surface.dispatchEvent(Object.assign(new Event(name, { bubbles: true }), {
    pointerId: 1, pointerType: 'touch', clientX: x, clientY: 20,
  })))
  finger('pointerdown', 240)
  finger('pointermove', 130)
  expect(host.querySelector('.workout-swipe-preview').hasAttribute('inert')).toBe(true)
  finger('pointerup', 120)
  wait(220)
  expect(current().cur).toBe(1)
  expect(facts('w')).toEqual([32.5, 30])
})

it('ticking and undoing still consume each field edit only on its own set', () => {
  mount()
  type(input('w'), '32.5')
  tick()
  expect(current().entries[0].sets[0]).toMatchObject({ w: 32.5, done: true })
  type(input('w'), '35')
  tick()
  expect(current().entries[0].sets[0]).toMatchObject({ w: 35, done: false })
  nav('Next')
  expect(facts('w')).toEqual([35, 30])
})

it('rechecks whether the unit is finished after the normal weight commit adds a warm-up row', () => {
  const exercise = entry('0585', [row(5)])
  exercise.target.warmup = 'own'
  exercise.target.warmupRows = [{ wp: 50, r: 8 }, { wp: 75, r: 5 }]
  mount([exercise, entry('0595', [row()])])
  tick()
  type(input('w'), '40')
  finishRest()
  expect(current().entries[0].sets.map(s => [s.w, s.done])).toEqual([[20, false], [30, false], [40, true]])
  expect(current().cur).toBe(0)
  expect(current().entries[1].sets[0].w).toBe(30)
})

function completeSetBeforeTimedHold(mass) {
  mount([entry('0585', [row()]), { id: '0463', target: { mode: 'time', sec: 30, autoHold: true },
    sets: [{ sec: 30, w: 0, done: false }] }], { autoHolds: true, timedSetOvertime: false }, mass)
  tick()
}

it.each([['focused', 'Resume', 70], ['parked in Why', 'Go now', 50]])(
  'commits the %s correction without starting the next hold until %s', (draft, action, mass) => {
    completeSetBeforeTimedHold(mass)
    type(input('w'), '32.5')
    if (draft === 'parked in Why') why()
    wait(90000)
    expect(current().cur).toBe(1)
    expect(facts('w')).toEqual([32.5, 0])
    wait(35000) // Long enough for an unwanted count-in AND hold to finish.
    expect(facts('done')).toEqual([true, false])
    expect(useUI.getState().countIn).toMatchObject({ owner: { idx: 1 }, waiting: true, paused: true })
    nav(action)
    if (action === 'Resume') {
      expect(useUI.getState().work).toBeNull()
      wait(3000)
    }
    expect(useUI.getState().work).toMatchObject({ owner: { idx: 1 }, total: 30 })
    wait(30000)
    expect(facts('done')).toEqual([true, true])
  })

it('starts the next hold on time when nothing was being edited', () => {
  completeSetBeforeTimedHold()
  wait(90000)
  expect(useUI.getState().countIn?.owner.idx).toBe(1)
  wait(3000)
  expect(useUI.getState().work).toMatchObject({ owner: { idx: 1 }, total: 30 })
  wait(30000)
  expect(facts('done')).toEqual([true, true])
})
