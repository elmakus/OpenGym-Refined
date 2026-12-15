// @vitest-environment happy-dom

/* QA, v1.3.9: importing a backup replaced the server copy outright, and a workout another device
   had synced meanwhile was gone. The import stays a deliberate replace, but the server is asked
   first: what it holds that the backup does not is said in the confirm, with the choice to merge
   it in (views/Settings.jsx doImport). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(), setRemoteAuth: vi.fn() }))
const h = vi.hoisted(() => ({ toast: vi.fn(), confirmSheet: vi.fn(), menuSheet: vi.fn(), storeBackupMedia: vi.fn(), syncMedia: vi.fn() }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: h.toast }) } }))
vi.mock('../sheets.jsx', () => ({ confirmSheet: h.confirmSheet, menuSheet: h.menuSheet }))
vi.mock('../lib/backup-media.js', () => ({ storeBackupMedia: h.storeBackupMedia }))
vi.mock('../lib/media-sync.js', () => ({ syncMedia: h.syncMedia }))
let { confirmBackupImport } = await import('../components/backup-restore.js')
import { mergeStates } from '../lib/sync-merge.ts'

import { api } from '../lib/api.js'
let { DEF, useStore } = await import('./useStore.js')

const clone = v => JSON.parse(JSON.stringify(v))
const ids = xs => (xs || []).map(x => x.id)
const workout = (id, d = '2026-09-20') => ({ id, d, start: 1, end: 2, entries: [] })
const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT').map(([, o]) => JSON.parse(o.body))
const signedIn = (S, rev) => {
  localStorage.setItem('gym_sync', JSON.stringify({ rev, ts: S._ts }))
  useStore.setState({ S, user: { id: 'u1' }, ready: true, sync: { offline: false, pending: false, lastSynced: 0 } })
}
const BACKUP = { ...clone(DEF), _ts: 50, restSec: 120, workouts: [workout('w1'), workout('w2')] }
const SERVER = { ...clone(DEF), _ts: 300, restSec: 60, workouts: [workout('w1'), workout('w2'), workout('elsewhere', '2026-09-26')], _rev: 7 }

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  ;({ DEF, useStore } = await import('./useStore.js'))
  ;({ confirmBackupImport } = await import('../components/backup-restore.js'))
  api.mockReset()
  for (const f of Object.values(h)) f.mockReset()
})
afterEach(() => { localStorage.clear(); useStore.setState({ S: clone(DEF), user: null, ready: false }) })

describe('importing a backup over a profile that moved on', () => {
  it('names the workouts on the server that the backup lacks', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, 6)
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const c = await useStore.getState().importConflict(BACKUP)
    expect(c).toMatchObject({ workouts: 1, rev: 7 })
  })

  it('distinguishes a failed paired read from a checked copy with no extras', async () => {
    signedIn(clone(DEF), 6)
    api.mockResolvedValueOnce({ state: clone(BACKUP), rev: 7 })
    expect(await useStore.getState().importConflict(BACKUP)).toMatchObject({ workouts: 0, plan: false, rev: 7 })
    api.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(useStore.getState().importConflict(BACKUP)).rejects.toThrow('Failed to fetch')
    useStore.setState({ user: null })
    expect(await useStore.getState().importConflict(BACKUP)).toMatchObject({ workouts: 0, device: true })
  })

  it('"Merge them in" keeps the backup\'s settings and every workout of both, pushed against the server\'s revision', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, 6)
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const c = await useStore.getState().importConflict(BACKUP)
    api.mockResolvedValueOnce({ ok: true, rev: 8 })
    await useStore.getState().importBackup(BACKUP, { check: c, merge: true })
    await useStore.getState().pushState()
    const put = puts().at(-1)
    expect(put.baseRev).toBe(7)
    expect(ids(put.state.workouts)).toEqual(['w1', 'w2', 'elsewhere'])
    expect(put.state.restSec).toBe(120)
  })

  // Review of 771184c9: a workout logged here and not yet sent was neither counted nor merged.
  it('counts this device\'s unsent workouts too, and "Merge them in" keeps them', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, 7)
    useStore.getState().update(s => { s.workouts.push(workout('unsent', '2026-09-27')) })
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const c = await useStore.getState().importConflict(BACKUP)
    expect(c).toMatchObject({ workouts: 2, local: true })   // 'elsewhere' on the server, 'unsent' here
    api.mockResolvedValueOnce({ ok: true, rev: 8 })
    await useStore.getState().importBackup(BACKUP, { check: c, merge: true })
    await useStore.getState().pushState()
    expect(ids(puts().at(-1).state.workouts)).toEqual(['w1', 'w2', 'elsewhere', 'unsent'])
  })

  it('"Replace anyway" replaces, against the revision the check read (or the copy\'s own)', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, 6)
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const check = await useStore.getState().importConflict(BACKUP)
    api.mockResolvedValueOnce({ ok: true, rev: 8 })
    await useStore.getState().importBackup(BACKUP, { check })
    await useStore.getState().pushState()
    let put = puts().at(-1)
    expect(put.baseRev).toBe(7)
    expect(ids(put.state.workouts)).toEqual(['w1', 'w2'])
    // A missing check must never downgrade into an unconditional replacement.
    await expect(useStore.getState().importBackup(BACKUP)).rejects.toThrow()
    api.mockResolvedValueOnce({ state: clone(BACKUP), rev: 8 })
    const retry = await useStore.getState().importConflict(BACKUP)
    api.mockResolvedValueOnce({ ok: true, rev: 9 })
    await useStore.getState().importBackup(BACKUP, { check: retry })
    await useStore.getState().pushState()
    put = puts().at(-1)
    expect(put.baseRev).toBe(8)
  })
})

// RC review 2026-10-07: a backup imported mid-workout dropped the workout running on this device.
// "Merge them in" set the backup's `active` (none) over it, and the replace took the backup's
// whole copy, `active` included. A running session lives on this device only, so no backup or
// server copy can stand in for it: it stays, in the unit of the copy that replaces this one.
describe('a backup imported while a workout is running', () => {
  const running = { start: 1000, entries: [{ id: 'bench', sets: [{ w: 100, r: 5, done: true }] }] }
  it('"Merge them in" keeps the running workout', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')], active: clone(running) }, 6)
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const c = await useStore.getState().importConflict(BACKUP)
    await useStore.getState().importBackup(BACKUP, { check: c, merge: true })
    expect(useStore.getState().S.active).toEqual(running)
  })
  it('"Replace anyway" and the plain import keep it too', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')], active: clone(running) }, 6)
    api.mockResolvedValueOnce({ state: clone(SERVER), rev: 7 })
    const check = await useStore.getState().importConflict(BACKUP)
    await useStore.getState().importBackup(BACKUP, { check })
    expect(useStore.getState().S.active).toEqual(running)
    useStore.setState({ user: null })
    useStore.getState().importBackup({ ...BACKUP, active: null })
    expect(useStore.getState().S.active).toEqual(running)
  })
  it('in the backup\'s unit when the backup is in another one', async () => {
    signedIn({ ...clone(DEF), _ts: 200, unit: 'kg', workouts: [workout('w1')], active: clone(running) }, 6)
    useStore.setState({ user: null })
    useStore.getState().importBackup({ ...BACKUP, unit: 'lb' })
    const S = useStore.getState().S
    expect(S.unit).toBe('lb')
    expect(S.active.start).toBe(1000)
    expect(S.active.entries[0].sets[0].w).not.toBe(100)
  })
  it('a backup taken mid-workout still brings its session when none runs here', async () => {
    signedIn({ ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, 6)
    useStore.setState({ user: null })
    useStore.getState().importBackup({ ...BACKUP, active: clone(running) })
    expect(useStore.getState().S.active).toEqual(running)
  })
})

// Data safety (owner, 10-14): without an account this copy is the only one. A workout logged
// since the backup was made is asked about, and "Merge them in" keeps it; nothing is sent anywhere.
describe('importing a backup with no account (local mode, a guest)', () => {
  const local = () => useStore.setState({ S: { ...clone(DEF), _ts: 200, workouts: [workout('w1'), workout('since', '2026-09-28')] }, user: null, ready: true })

  it('names the workouts on this device that the backup lacks, without asking a server', async () => {
    local()
    const c = await useStore.getState().importConflict(BACKUP)
    expect(c).toMatchObject({ workouts: 1, device: true })
    expect(api).not.toHaveBeenCalled()
  })

  it('"Merge them in" keeps the backup\'s settings and every workout of both', async () => {
    local()
    const c = await useStore.getState().importConflict(BACKUP)
    await useStore.getState().importBackup(BACKUP, { check: c, merge: true })
    const S = useStore.getState().S
    expect(ids(S.workouts).sort()).toEqual(['since', 'w1', 'w2'])
    expect(S.restSec).toBe(120)
    expect(api).not.toHaveBeenCalled()
  })

  it('"Replace anyway" still replaces', async () => {
    local()
    const check = await useStore.getState().importConflict(BACKUP)
    await useStore.getState().importBackup(BACKUP, { check })
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w2'])
  })
})

describe('the profile and its attached files are one import decision', () => {
  const slot = { id: '0017', sets: 3, repsMin: 10, reps: 15, prog: 'adp', members: [{ id: '0652', bodyweight: true }, { id: '2330', prog: 'adp' }] }
  const triple = { id: 'a', name: 'Triple', ex: [slot] }
  const standalone = { id: 'b', name: 'Standalone', ex: [{ id: '2330', sets: 2, repsMin: 10, reps: 15, prog: 'adp' }] }
  const profile = r => ({ ...clone(DEF), _ts: 200, routines: r ? [clone(r)] : [] })
  const pick = async state => {
    const onDone = vi.fn()
    await confirmBackupImport({ state, files: [{ hash: 'sample' }] }, { onDone })
    const menu = h.menuSheet.mock.calls.at(-1)?.[0]
    return { onDone, menu, replace: menu?.items[0].onClick || h.confirmSheet.mock.calls.at(-1)?.[0].onConfirm, merge: menu?.items[1].onClick }
  }
  const noImport = (before, onDone) => {
    expect(useStore.getState().S).toBe(before)
    expect(h.toast).not.toHaveBeenCalledWith('Backup imported')
    expect(onDone).not.toHaveBeenCalled()
    expect(h.syncMedia).not.toHaveBeenCalled()
    expect(puts()).toHaveLength(0)
  }

  it('does not report a plan change for the same routines and earned stages stamped at different times', async () => {
    const device = { ...profile({ ...triple, _ts: 200, _f: { ex: 100 } }), groupStages: { old: { _ts: 10, earned: true }, removed: { _ts: 20 } } }
    useStore.setState({ user: null, ready: true, S: device })
    const backup = { ...profile(triple), groupStages: { old: { _ts: 3, earned: true } } }
    expect((await useStore.getState().importConflict(backup)).plan).toBe(false)
    delete backup.groupStages.old
    expect((await useStore.getState().importConflict(backup)).plan).toBe(true)
  })

  it.each(['local', 'paired', 'unsent'])('refuses a conflicting %s Merge before media and permits explicit Replace', async kind => {
    const local = profile(kind === 'paired' ? null : standalone)
    const server = { ...profile(kind === 'paired' ? standalone : null), _wid: 'server' }
    if (kind === 'local') useStore.setState({ user: null, ready: true, S: local })
    else {
      signedIn(local, 4)
      if (kind === 'unsent') useStore.getState().update(s => { s.restSec++ })
      api.mockResolvedValue({ state: server, rev: 5 })
    }
    const before = useStore.getState().S
    const backup = profile(triple)
    const { merge, onDone, menu } = await pick(backup)
    expect(menu?.subtitle).toMatch(/plan.*stage/i)
    await merge()
    noImport(before, onDone)
    expect(h.toast.mock.calls.at(-1)[0]).toMatch(/pull.?down.*10–15.*(Standalone|Triple)/i)
    expect(h.storeBackupMedia).not.toHaveBeenCalled()
    const choice = await pick(backup)
    await choice.replace()
    expect(choice.onDone).toHaveBeenCalledOnce()
    expect(h.storeBackupMedia).toHaveBeenCalledOnce()
    expect(h.syncMedia).toHaveBeenCalledOnce()
    expect(ids(useStore.getState().S.routines)).toEqual(['a'])
    expect(backup).toEqual(profile(triple))
    if (kind !== 'local') {
      api.mockResolvedValueOnce({ rev: 6 })
      await useStore.getState().pushState()
      expect(puts().at(-1)).toMatchObject({ baseRev: 5, baseWid: 'server' })
    }
  })

  it.each(['unknown', 'malformed', 'duplicate'])('refuses %s incoming members before any file is stored', async kind => {
    const local = profile()
    useStore.setState({ S: local, user: null })
    const backup = profile(triple)
    const members = backup.routines[0].ex[0].members
    if (kind === 'malformed') members.pop()
    else members[0].id = kind === 'unknown' ? 'missing-custom' : '0017'
    const choice = await pick(backup)
    await choice.replace?.()
    noImport(local, choice.onDone)
    expect(h.storeBackupMedia).not.toHaveBeenCalled()
    expect(h.toast).toHaveBeenCalled()
  })

  it.each(['read', 'confirmation', 'write id', 'media', 'during read'])('stops on a failed read or stale owner or copy at %s', async phase => {
    const local = profile()
    signedIn(local, 4)
    if (phase === 'read') api.mockRejectedValueOnce(new TypeError('Offline'))
    else api.mockImplementationOnce(async () => {
      if (phase === 'during read') useStore.getState().setUser({ id: 'other' })
      return { state: profile(), rev: 5 }
    })
    const choice = await pick(profile())
    if (phase === 'confirmation') useStore.getState().update(s => { s.restSec++ })
    if (phase === 'write id') localStorage.setItem('gym_state_wid', 'another-write')
    let expected = useStore.getState().S
    if (phase === 'media') h.storeBackupMedia.mockImplementationOnce(async () => {
      useStore.getState().setUser({ id: 'other' })
      expected = useStore.getState().S
    })
    await choice.replace?.()
    noImport(expected, choice.onDone)
    if (phase !== 'media') expect(h.storeBackupMedia).not.toHaveBeenCalled()
    expect(h.toast).toHaveBeenCalled()
  })

  it('offers a merge for achievement differences alone and uses a causal stamp after both known copies', async () => {
    const high = Date.now() + 100000
    const local = { ...profile(), groupStages: { old: { _ts: high }, other: { earned: true, _ts: 40 } } }
    signedIn(local, 4)
    const server = { ...clone(local), _ts: high + 1, _wid: 'latest' }
    api.mockResolvedValueOnce({ state: server, rev: 8 })
    const backup = { ...profile(), groupStages: { old: { _ts: 10, earned: true } } }
    const { merge } = await pick(backup)
    await merge()
    const restored = useStore.getState().S
    expect(restored.groupStages).toEqual({ old: { _ts: high + 2, earned: true }, other: { earned: true, _ts: 40 } })
    expect(mergeStates(server, restored).groupStages).toEqual(restored.groupStages)
    expect(backup.groupStages.old._ts).toBe(10)
    api.mockResolvedValueOnce({ rev: 9 })
    await useStore.getState().pushState()
    expect(puts().at(-1)).toMatchObject({ baseRev: 8, baseWid: 'latest' })
  })

  it('accepts a compatible range without losing the original plan or restamping the input', async () => {
    const local = profile(standalone)
    local.routines[0].ex[0].repsMin = 8
    local.routines[0].ex[0].reps = 12
    useStore.setState({ user: null, S: local })
    const backup = profile(triple)
    const { merge, onDone } = await pick(backup)
    await merge()
    expect(ids(useStore.getState().S.routines).sort()).toEqual(['a', 'b'])
    expect(backup).toEqual(profile(triple))
    expect(onDone).toHaveBeenCalledOnce()
  })
})
