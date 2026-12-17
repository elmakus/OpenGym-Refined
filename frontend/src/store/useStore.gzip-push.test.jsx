// @vitest-environment happy-dom

/* The sync push asks api() for a gzipped body only when the server's GET /api/config says
   `gzip_body` (#1489). An older server, or a config not read yet, gets the plain body it always
   did. A server that refuses the gzipped body anyway (an old server behind a stale config reads
   the bytes as JSON) gets the same push plain at once, and plain from then on. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(), setRemoteAuth: vi.fn() }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: vi.fn() }) } }))

import { api } from '../lib/api.js'
import { DEF, useStore } from './useStore.js'

const clone = v => JSON.parse(JSON.stringify(v))
const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT').map(([, o]) => o)
const signedIn = config => {
  const S = { ...clone(DEF), _ts: 100 }
  localStorage.setItem('gym_sync', JSON.stringify({ rev: 3, ts: S._ts }))
  useStore.setState({ S, config, user: { id: 'u1' }, ready: true, sync: { offline: false, pending: false, lastSynced: 0 } })
}
const refusal = (status, error) => Object.assign(new Error(error), { status, data: { error } })

function running() {
  const active = { id: 'run', entries: [{ id: '2330', sets: [{ w: 20, r: 9, done: true, plannedRest: 60 }] }] }
  const local = { ...clone(active), mediaViews: { 2330: 'stock' } }
  const openingReason = { kind: 'plan', selected: 20 }
  Object.assign(local.entries[0], { loadBasis: 'total', openingReason, swappedThroughRound: 1 })
  Object.assign(local.entries[0].sets[0], { loadReason: openingReason, restRound: 1, closesRound: true, prescribedReps: 10 })
  useStore.setState({ S: { ...useStore.getState().S, active: clone(local) } })
  return () => {
    for (const p of puts()) expect(JSON.parse(p.body).state.active).toEqual(active)
    expect(useStore.getState().S.active).toEqual(local)
  }
}

beforeEach(() => { localStorage.clear(); api.mockReset() })
afterEach(() => { localStorage.clear(); useStore.setState({ S: clone(DEF), user: null, ready: false, config: null }) })

describe('sync push gzip', () => {
  it('asks for gzip when the server says gzip_body, the 409 retry too', async () => {
    signedIn({ gzip_body: true })
    const check = running()
    api.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409, data: { state: { ...clone(DEF), _ts: 50, _rev: 4 }, rev: 4 } }))
    api.mockResolvedValueOnce({ ok: true, rev: 5 })
    await useStore.getState().pushState()
    expect(puts().map(o => o.gzip)).toEqual([true, true])
    check()
  })

  it('an old server (no gzip_body, or no config yet) gets the plain body', async () => {
    for (const config of [{ allow_guest: false }, null]) {
      api.mockReset()
      signedIn(config)
      const check = running()
      api.mockResolvedValueOnce({ ok: true, rev: 4 })
      await useStore.getState().pushState()
      expect(puts()).toHaveLength(1)
      expect(puts()[0].gzip).toBeFalsy()
      check()
    }
  })

  it('keeps a restored gallery local and owed until the API can keep extras private', async () => {
    signedIn({ media: { builtin: true } })
    const c = { id: 'c1', custom: true, media: { hash: 'one', more: [{ hash: 'two' }] } }
    useStore.setState({ S: { ...useStore.getState().S, customEx: [c] } })
    api.mockResolvedValueOnce({ media: { builtin: true } })
    await useStore.getState().pushState()
    expect(puts()).toHaveLength(0)
    expect(useStore.getState().S.customEx).toEqual([c])
    expect(useStore.getState().sync.pending).toBe(true)
    api.mockResolvedValueOnce({ media: { exerciseGallery: true } }).mockResolvedValueOnce({ ok: true, rev: 4 })
    await useStore.getState().pushState()
    expect(JSON.parse(puts()[0].body).state.customEx).toEqual([c])
  })

  it('a refusal that is not about the encoding is not retried plain', async () => {
    signedIn({ gzip_body: true })
    api.mockRejectedValueOnce(refusal(400, 'invalid state'))
    await useStore.getState().pushState()
    expect(puts().map(o => o.gzip)).toEqual([true])
  })

  // Last on purpose: after it this store sends plain for the rest of the run.
  it('a server that reads the gzip as bad JSON gets the push plain, and plain after that', async () => {
    signedIn({ gzip_body: true })
    const check = running()
    api.mockRejectedValueOnce(refusal(400, 'invalid json'))
    api.mockResolvedValueOnce({ ok: true, rev: 4 })
    await useStore.getState().pushState()
    expect(puts().map(o => !!o.gzip)).toEqual([true, false])
    expect(JSON.parse(puts()[1].body).baseRev).toBe(3)
    check()

    api.mockReset()
    signedIn({ gzip_body: true })
    api.mockResolvedValueOnce({ ok: true, rev: 5 })
    await useStore.getState().pushState()
    expect(puts().map(o => !!o.gzip)).toEqual([false])
  })
})
