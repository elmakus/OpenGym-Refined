// @vitest-environment happy-dom

/* A paired phone whose server stops accepting it (Discord report, v1.3.8): a token expired or
   revoked by "sign out everywhere", a secret that did not survive a migration, a proxy in front
   refusing the Bearer header. It used to unpair itself silently on the next cold start while it
   went on showing the account; every change after that "synced" into Capacitor's own asset
   server (which answers any path, PUT included, with index.html and a 200), and Disconnect then
   wiped the week that only the phone had. Here the phone keeps its pairing, its account and its
   data, says the server refuses it, and pairing it again merges what it kept.

   Real modules: store/useStore.js, lib/api.js, lib/remote.js, lib/mobile.js. Mocked: the
   Capacitor plugins (an in-memory Directory.Data), and fetch, which plays the self-hosted server
   at BASE and Capacitor's local server for any other URL. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncFingerprint } from '../lib/sync-changes.js'

const h = vi.hoisted(() => {
  vi.stubEnv('VITE_MOBILE', '1')   // lib/mobile.js: MOBILE = import.meta.env.VITE_MOBILE === '1'
  // `refuse`: file names whose writes fail, like a full disk.
  return { files: new Map(), server: null, calls: [], refuse: new Set() }
})

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA', Documents: 'DOCUMENTS', Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: {
    readFile: async ({ path, directory }) => {
      const k = directory + '/' + path
      if (!h.files.has(k)) throw new Error('File does not exist')
      return { data: h.files.get(k) }
    },
    writeFile: async ({ path, directory, data }) => {
      if (h.refuse.has(path)) throw new Error('No space left on device')
      h.files.set(directory + '/' + path, data)
      return { uri: 'file://' + path }
    },
  },
}))
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: { cancel: async () => {}, checkPermissions: async () => ({ display: 'granted' }), requestPermissions: async () => ({ display: 'granted' }), schedule: async () => {} },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: () => ({ remove() {} }) } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true }, registerPlugin: () => ({}) }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: () => {} }) } }))

const BASE = 'https://gym.example.com'
const USER = { id: 'u1', name: 'andi', admin: true }
const clone = v => JSON.parse(JSON.stringify(v))
const workout = (id, d) => ({ id, d, start: 1, entries: [] })
const routine = (id, reps) => ({ id, name: id, ex: [{ id: 'bench', sets: 2, reps }] })
const INDEX_HTML = '<!doctype html><html><head><title>openGym</title></head><body><div id="root"></div></body></html>'
const res = (status, body, type = 'application/json') => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: k => (k.toLowerCase() === 'content-type' ? type : null) },
  json: async () => JSON.parse(body),
  text: async () => body,
})
const json = (status, body) => res(status, JSON.stringify(body))

function installFetch() {
  h.calls = []
  globalThis.fetch = window.fetch = vi.fn(async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    h.calls.push({ url: String(url), method, auth: init.headers?.Authorization || null, body: init.body ? JSON.parse(init.body) : null })
    if (String(url).startsWith(BASE)) return h.server(String(url).slice(BASE.length), method, init)
    // Capacitor's WebViewLocalServer: index.html and 200 for every extension-less path, any method.
    const last = String(url).split('?')[0].split('/').pop()
    return last.includes('.') ? res(404, '') : res(200, INDEX_HTML, 'text/html')
  })
}
const refusing = () => json(401, { error: 'not signed in' })
// The paired server, as api/server.js answers: a revision per document, 409 on a stale baseRev.
function serverWith(doc) {
  const srv = { doc: clone(doc), puts: [] }
  srv.handle = (path, method, init) => {
    if (path === '/api/me') return json(200, { user: USER })
    if (path === '/api/config') return json(200, { invite_only: false, allow_guest: true })
    if (path === '/api/pair/redeem') return json(200, { token: 'TOKEN-NEW', user: USER })
    if (path === '/api/data/rev') return json(200, { rev: srv.doc._rev })
    if (path === '/api/data' && method === 'GET') return json(200, { state: clone(srv.doc), rev: srv.doc._rev })
    if (path === '/api/data' && method === 'PUT') {
      const body = JSON.parse(init.body)
      srv.puts.push(body)
      if (body.baseRev != null && body.baseRev !== srv.doc._rev) return json(409, { error: 'conflict', rev: srv.doc._rev, state: clone(srv.doc) })
      srv.doc = { ...body.state, _rev: srv.doc._rev + 1 }
      delete srv.doc.active
      return json(200, { ok: true, rev: srv.doc._rev })
    }
    if (path === '/api/logout') return json(200, { ok: true })
    return json(404, { error: 'not found' })
  }
  h.server = srv.handle
  return srv
}

const readFile = name => { const v = h.files.get('DATA/' + name); return v == null ? null : JSON.parse(v) }
const serverCalls = () => h.calls.filter(c => c.url.startsWith(BASE))
const localCalls = () => h.calls.filter(c => !c.url.startsWith(BASE))
// The store's timers (the 800 ms file mirror, the push debounce, a request's timeout) run on a
// fake clock, so "wait for the debounce" is a clock moved past it rather than real sleep a busy
// machine can make late. Promises still settle for real between the steps.
const sleep = ms => vi.advanceTimersByTimeAsync(ms)
const ids = xs => (xs || []).map(x => x.id)

// Server rev 5 holds w1 and the push-day routine at 10 reps; the phone is paired and in step.
const SERVER_STATE = { _ts: 1000, _rev: 5, unit: 'kg', restSec: 90, workouts: [workout('w1', '2026-09-10')], routines: [routine('push', 10)], bodyweight: [] }
// At collection, not in a hook: the cold transform of the store's imports (the 1 MB exercise
// table among them) takes seconds, and under a parallel run it went past the hook's timeout.
const { DEF } = await import('./useStore.js')
// `synced`: it last agreed with the server under this version, so it knows what that copy was.
function pairedPhone({ localStorage: withLocal = true, mirror, synced = true } = {}) {
  h.files.clear()
  localStorage.clear()
  const S = { ...clone(DEF), ...clone(SERVER_STATE) }
  delete S._rev
  h.files.set('DATA/opengym-remote.json', JSON.stringify({ mode: 'remote', base: BASE, token: 'TOKEN-OLD', user: USER }))
  h.files.set('DATA/opengym-state.json', JSON.stringify(mirror || S))
  h.files.set('DATA/opengym-state-owner.json', JSON.stringify({ owner: USER.id, ts: (mirror || S)._ts }))
  if (withLocal) {
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
    localStorage.setItem('gym_user', JSON.stringify(USER))
    localStorage.setItem('gym_owner', USER.id)
    localStorage.setItem('gym_sync', JSON.stringify({ rev: 5, ts: 1000 }))
    if (synced) localStorage.setItem('gym_synced_fp', JSON.stringify(syncFingerprint(S)))
  }
}
// What an earlier version left on a phone after the boot 401: the account, but a pairing file
// that says local, and no marker or dirty flag (the fake pushes into index.html cleared them).
function zombiePhone(local) {
  h.files.clear()
  localStorage.clear()
  localStorage.setItem('gym_user', JSON.stringify(USER))
  localStorage.setItem('gym_owner', USER.id)
  localStorage.setItem('gym_guest', '1')
  localStorage.setItem('gym_state_v1', JSON.stringify(local))
  h.files.set('DATA/opengym-remote.json', JSON.stringify({ mode: 'local' }))
  h.files.set('DATA/opengym-state.json', JSON.stringify(local))
}

// Every test boots its own store; the ones before it must not write into its files. Their
// debounced mirror write and push are flushed the way a page being hidden flushes them, then
// they are signed out so no poll of theirs runs later.
let stores = []
async function freshStore() {
  vi.resetModules()
  const { useStore } = await import('./useStore.js')
  stores.push(useStore)
  return useStore
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); installFetch(); h.refuse.clear() })
afterEach(async () => {
  window.dispatchEvent(new Event('pagehide'))
  await sleep(20)
  for (const s of stores) s.setState({ user: null, ready: false })
  stores = []
  localStorage.clear()
  vi.useRealTimers()
})

describe('boot when the server refuses the pairing token', () => {
  it('keeps the pairing, the account and the data, and says the server refuses this phone', async () => {
    pairedPhone()
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    const st = useStore.getState()

    expect(readFile('opengym-remote.json')).toEqual({ mode: 'remote', base: BASE, token: 'TOKEN-OLD', user: USER })
    expect(st.user).toEqual(USER)
    expect(st.isGuest()).toBe(false)
    expect(st.sync).toMatchObject({ status: 'auth', auth: true, lastError: { status: 401, code: 'auth' }, server: BASE })
  })

  it('a change made meanwhile goes to the paired server with the token, and stays owed', async () => {
    pairedPhone()
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    h.calls = []

    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()

    expect(localCalls()).toHaveLength(0)
    expect(serverCalls()).toEqual([expect.objectContaining({ url: BASE + '/api/data', method: 'PUT', auth: 'Bearer TOKEN-OLD' })])
    expect(localStorage.getItem('gym_dirty')).toBe('1')
    expect(useStore.getState().sync).toMatchObject({ status: 'auth', pending: true, lastSynced: 0 })
    expect(useStore.getState().unsyncedChanges()).toEqual({ owed: true, count: 1 })
  })

  it('a phone that last synced under an older version knows a change is owed, not how many', async () => {
    pairedPhone({ synced: false })
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()
    expect(useStore.getState().unsyncedChanges()).toEqual({ owed: true, count: null })
  })

  it('the next cold start asks the server again, and heals by itself once it accepts the token', async () => {
    pairedPhone()
    h.server = refusing
    let useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()

    const srv = serverWith(SERVER_STATE)   // the proxy in front was fixed
    useStore = await freshStore()
    await useStore.getState().boot()
    expect(srv.puts.at(-1)).toMatchObject({ baseRev: 5 })
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w2'])
    expect(localStorage.getItem('gym_dirty')).toBeNull()
    expect(useStore.getState().sync).toMatchObject({ status: 'ok', auth: false, pending: false })
    expect(useStore.getState().sync.lastSynced).toBeGreaterThan(0)
  })

  it('a 200 page that is not the server\'s answer is an error, not a sign-out', async () => {
    pairedPhone()
    h.server = () => res(200, INDEX_HTML, 'text/html')
    const useStore = await freshStore()
    await useStore.getState().boot()
    const st = useStore.getState()
    expect(st.user).toEqual(USER)
    expect(localStorage.getItem('gym_user')).not.toBeNull()
    expect(st.sync).toMatchObject({ status: 'error', lastError: { status: 200, code: 'bad-response' } })
    expect(readFile('opengym-remote.json')).toMatchObject({ mode: 'remote' })
  })

  it('mid-session, a refused push and a refused pull say so instead of passing in silence', async () => {
    pairedPhone()
    serverWith(SERVER_STATE)
    const useStore = await freshStore()
    await useStore.getState().boot()
    expect(useStore.getState().sync.status).toBe('ok')

    h.server = refusing
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()
    expect(localStorage.getItem('gym_dirty')).toBe('1')
    expect(useStore.getState().sync).toMatchObject({ status: 'auth', pending: true })
    expect(await useStore.getState().syncNow()).toMatchObject({ status: 'auth', lastError: { status: 401 } })
  })
})

describe('a phone an earlier version already unpaired', () => {
  const week = () => ({ ...clone(SERVER_STATE), _ts: 3000, _rev: undefined, restSec: 60, routines: [routine('push', 15), routine('new-plan', 8)], workouts: [workout('w1', '2026-09-10'), workout('w-week', '2026-09-18')] })

  it('is recognised at boot: its data is owed, nothing goes to the app\'s own asset server, and it asks to be paired again', async () => {
    zombiePhone(week())
    const useStore = await freshStore()
    await useStore.getState().boot()
    expect(useStore.getState().user).toEqual(USER)
    expect(useStore.getState().sync).toMatchObject({ status: 'auth', lastError: { status: 0, code: 'not-paired' }, server: null, pending: true })
    expect(localStorage.getItem('gym_dirty')).toBe('1')

    useStore.getState().update(s => { s.restSec = 45 })
    await useStore.getState().pushState()
    await useStore.getState().syncNow()
    expect(h.calls).toHaveLength(0)                       // not a single request, anywhere
    expect(localStorage.getItem('gym_dirty')).toBe('1')
    expect(useStore.getState().sync.status).toBe('auth')
  })

  it('pairing it again with the same account merges the week, the routine edits and the settings — no question asked', async () => {
    zombiePhone(week())
    const useStore = await freshStore()
    await useStore.getState().boot()
    const srv = serverWith(SERVER_STATE)
    const ask = vi.fn(async () => false)

    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', ask)

    expect(ask).not.toHaveBeenCalled()
    const S = useStore.getState().S
    expect(ids(S.workouts)).toEqual(['w1', 'w-week'])
    expect(S.routines.find(r => r.id === 'push').ex[0].reps).toBe(15)
    expect(ids(S.routines).sort()).toEqual(['new-plan', 'push'])
    expect(S.restSec).toBe(60)
    expect(srv.puts.at(-1).baseRev).toBe(5)
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w-week'])
    expect(useStore.getState().sync).toMatchObject({ status: 'ok', server: BASE, auth: false })
    expect(readFile('opengym-remote.json')).toMatchObject({ mode: 'remote', base: BASE, token: 'TOKEN-NEW' })
  })

  it('Disconnect does not wipe the week the server never saw', async () => {
    zombiePhone(week())
    const useStore = await freshStore()
    await useStore.getState().boot()
    await sleep(900)                                      // the file mirror's debounce

    const r = await useStore.getState().disconnectServer()

    expect(r).toMatchObject({ owed: true })
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w-week'])
    expect(localStorage.getItem('gym_state_v1')).toContain('w-week')
    await sleep(900)
    expect(ids(readFile('opengym-state.json').workouts)).toEqual(['w1', 'w-week'])
    expect(useStore.getState().user).toEqual(USER)
    expect(h.calls).toHaveLength(0)
  })
})

describe('Disconnect anyway keeps the owed changes for the next pairing', () => {
  it('stashes them in storage and in a file, wipes the phone, and merges them back when paired to the same server and account', async () => {
    pairedPhone()
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()

    expect(await useStore.getState().disconnectServer()).toEqual({ owed: true, count: 1 })
    const r = await useStore.getState().disconnectServer({ force: true })
    expect(r).toEqual({ owed: true, count: 1, stashed: true })
    expect(useStore.getState().user).toBeNull()
    expect(useStore.getState().S.workouts).toEqual([])
    expect(readFile('opengym-remote.json')).toEqual({ mode: 'local' })
    expect(useStore.getState().sync).toMatchObject({ status: 'local', server: null })
    const stash = readFile('opengym-stash.json')
    expect(Object.keys(stash)).toEqual([BASE + '|u1'])
    expect(ids(stash[BASE + '|u1'].state.workouts)).toEqual(['w1', 'w2'])
    expect(JSON.parse(localStorage.getItem('gym_stash'))[BASE + '|u1']).toBeTruthy()

    // localStorage lost as well: the file alone brings it back.
    localStorage.removeItem('gym_stash')
    const srv = serverWith({ ...SERVER_STATE, workouts: [...SERVER_STATE.workouts, workout('w-web', '2026-09-16')], _rev: 6 })
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))

    expect(ids(srv.doc.workouts).sort()).toEqual(['w-web', 'w1', 'w2'])
    expect(ids(useStore.getState().S.workouts).sort()).toEqual(['w-web', 'w1', 'w2'])
    expect(readFile('opengym-stash.json')).toEqual({})
    expect(localStorage.getItem('gym_stash')).toBeNull()
    expect(localStorage.getItem('gym_dirty')).toBeNull()
    // Paired from Settings, not from the first-launch screen: no permission steps.
    expect(useStore.getState().permSteps).toBe(false)
  })

  it('killed straight after, the next start is local and empty: the account\'s copy is in the stash, not back on the screen', async () => {
    pairedPhone()
    h.server = refusing
    let useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()
    await sleep(900)
    expect(await useStore.getState().disconnectServer({ force: true })).toMatchObject({ stashed: true })

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(useStore.getState().user).toBeNull()
    expect(useStore.getState().S.workouts).toEqual([])
    expect(ids(readFile('opengym-stash.json')[BASE + '|u1'].state.workouts)).toEqual(['w1', 'w2'])
  })

  it('a stash for another account stays where it is', async () => {
    pairedPhone()
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().disconnectServer({ force: true })

    const srv = serverWith(SERVER_STATE)
    h.server = (path, method, init) => (path === '/api/pair/redeem' ? json(200, { token: 'T2', user: { id: 'u2', name: 'bea' } }) : srv.handle(path, method, init))
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1'])
    expect(Object.keys(readFile('opengym-stash.json'))).toEqual([BASE + '|u1'])
  })
})

describe('another account paired on a phone that still owes the first', () => {
  it('keeps the first account\'s changes aside under its own server, and gives them back when it pairs again', async () => {
    pairedPhone()
    h.server = refusing
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()

    const srv = serverWith(SERVER_STATE)
    const OTHER = 'https://other.example.com'
    const bea = { id: 'u2', name: 'bea' }
    h.server = (path, method, init) => (path === '/api/pair/redeem' ? json(200, { token: 'T2', user: bea }) : srv.handle(path, method, init))
    const prevFetch = globalThis.fetch
    globalThis.fetch = window.fetch = vi.fn(async (url, init = {}) => {
      h.calls.push({ url: String(url), method: (init.method || 'GET').toUpperCase(), auth: init.headers?.Authorization || null })
      return String(url).startsWith(OTHER) ? h.server(String(url).slice(OTHER.length), (init.method || 'GET').toUpperCase(), init) : prevFetch(url, init)
    })
    await useStore.getState().connectToServer('other.example.com', 'ABCD2345', vi.fn(async () => false))

    expect(ids(useStore.getState().S.workouts)).toEqual(['w1'])          // bea's copy is her server's
    expect(ids(srv.doc.workouts)).toEqual(['w1'])                        // and nothing of andi's went there
    const stash = readFile('opengym-stash.json')
    expect(Object.keys(stash)).toEqual([BASE + '|u1'])                   // keyed by andi's server, not bea's
    expect(ids(stash[BASE + '|u1'].state.workouts)).toEqual(['w1', 'w2'])
    expect(stash[BASE + '|u1'].name).toBe('andi')

    installFetch()
    const home = serverWith(SERVER_STATE)
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w2'])
    expect(ids(home.doc.workouts)).toEqual(['w1', 'w2'])
    expect(readFile('opengym-stash.json')).toEqual({})
  })
})

describe('remote-mode boot and the durable file mirror', () => {
  it('with localStorage gone, a change only the mirror holds is merged with the server copy and pushed', async () => {
    const mirror = { ...clone(SERVER_STATE), _ts: 5000, workouts: [workout('w1', '2026-09-10'), workout('w2', '2026-09-20')] }
    delete mirror._rev
    pairedPhone({ localStorage: false, mirror })
    const srv = serverWith({ ...SERVER_STATE, workouts: [...SERVER_STATE.workouts, workout('w-web', '2026-09-19')], _rev: 6 })
    const useStore = await freshStore()
    await useStore.getState().boot()
    await sleep(900)

    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w-web', 'w2'])
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w-web', 'w2'])
    expect(srv.puts.at(-1).baseRev).toBe(6)
    expect(ids(readFile('opengym-state.json').workouts)).toEqual(['w1', 'w-web', 'w2'])
  })

  it('an ordinary start, mirror and storage in step, pulls as before and pushes nothing', async () => {
    pairedPhone()
    const srv = serverWith(SERVER_STATE)
    const useStore = await freshStore()
    await useStore.getState().boot()
    expect(srv.puts).toHaveLength(0)
    expect(useStore.getState().sync).toMatchObject({ status: 'ok', pending: false })
  })

  it('with storage behind the mirror (a save it refused), the mirror\'s change is merged with the server copy, not pushed over it', async () => {
    const mirror = { ...clone(SERVER_STATE), _ts: 5000, workouts: [workout('w1', '2026-09-10'), workout('w2', '2026-09-20')] }
    delete mirror._rev
    pairedPhone({ mirror })
    const srv = serverWith({ ...SERVER_STATE, workouts: [...SERVER_STATE.workouts, workout('w-web', '2026-09-19')], _rev: 6 })
    const useStore = await freshStore()
    await useStore.getState().boot()

    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w-web', 'w2'])
    expect(srv.puts.at(-1).baseRev).toBe(6)
  })
})

/* The mirror is only ever the copy of the account the phone is paired with, as it last stood.
   Whatever replaces the copy wholesale — another account paired, the server's copy adopted —
   used to reach the file only 800 ms later, and an adopted copy keeps the server's older `_ts`:
   a start in between found the file "newer", took the copy it held, and pushed it over the
   server's with a baseRev that matched. Here the app is killed straight after each of those, or
   the file cannot be written at all, and the next cold start puts nothing back. */
describe('the file mirror never brings back a copy that is not this account\'s latest', () => {
  const BEA = { id: 'u2', name: 'bea' }
  // Bea's account on the same server: her own document, and the pairing code that is hers.
  const beaServer = () => {
    const srv = serverWith({ _ts: 500, _rev: 3, unit: 'kg', workouts: [workout('b1', '2026-09-01')], routines: [], bodyweight: [] })
    h.server = (path, method, init) => (path === '/api/me' || path === '/api/pair/redeem' ? json(200, { token: 'T2', user: BEA }) : srv.handle(path, method, init))
    return srv
  }
  // Andi logs a workout on the paired phone; it reaches his server and the file.
  const andiLogged = async () => {
    pairedPhone()
    serverWith(SERVER_STATE)
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push(workout('a-secret', '2026-09-21')) })
    await useStore.getState().pushState()
    await sleep(900)
    expect(ids(readFile('opengym-state.json').workouts)).toEqual(['w1', 'a-secret'])
    return useStore
  }

  it('another account paired, then the app killed at once: the next start keeps her copy, and nothing of his reaches her account', async () => {
    let useStore = await andiLogged()
    const bea = beaServer()
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))
    expect(ids(useStore.getState().S.workouts)).toEqual(['b1'])

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(useStore.getState().S.workouts)).toEqual(['b1'])
    expect(ids(bea.doc.workouts)).toEqual(['b1'])
    expect(bea.puts).toHaveLength(0)
  })

  it('another account paired while the file cannot be written: his copy left in it is never taken for hers', async () => {
    let useStore = await andiLogged()
    const bea = beaServer()
    h.refuse.add('opengym-state.json')
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))
    await sleep(900)
    expect(ids(readFile('opengym-state.json').workouts)).toEqual(['w1', 'a-secret'])

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(useStore.getState().S.workouts)).toEqual(['b1'])
    expect(ids(bea.doc.workouts)).toEqual(['b1'])
    expect(bea.puts).toHaveLength(0)
  })

  it('a phone that kept its own workouts out of the account does not push them in on the next start', async () => {
    h.files.clear()
    localStorage.clear()
    const local = { ...clone(DEF), _ts: Date.now(), workouts: [workout('mine', '2026-09-20')] }
    localStorage.setItem('gym_state_v1', JSON.stringify(local))
    h.files.set('DATA/opengym-remote.json', JSON.stringify({ mode: 'local' }))
    h.files.set('DATA/opengym-state.json', JSON.stringify(local))
    let useStore = await freshStore()
    await useStore.getState().boot()
    const srv = serverWith(SERVER_STATE)
    const ask = vi.fn(async () => false)
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', ask)
    expect(ask).toHaveBeenCalled()
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1'])

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1'])
    expect(ids(srv.doc.workouts)).toEqual(['w1'])
    expect(srv.puts).toHaveLength(0)
  })

  // The phone's clock runs ahead: its copy says 3000, while the newer revision the server holds
  // was written by a device whose clock says 2000. The pull adopts that revision as it is.
  const clockAhead = () => {
    const mine = { ...clone(DEF), ...clone(SERVER_STATE), _ts: 3000 }
    delete mine._rev
    pairedPhone({ mirror: mine })
    localStorage.setItem('gym_state_v1', JSON.stringify(mine))
    localStorage.setItem('gym_sync', JSON.stringify({ rev: 5, ts: 3000 }))
    return serverWith({ ...SERVER_STATE, _ts: 2000, _rev: 6, workouts: [...SERVER_STATE.workouts, workout('w-other', '2026-09-19')] })
  }

  it('a copy adopted from the server with an older clock stays adopted after a kill straight after', async () => {
    const srv = clockAhead()
    let useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w-other'])

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w-other'])
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w-other'])
    expect(srv.puts).toHaveLength(0)
  })

  it('with the file not writable at all, the copy before the adopt is merged at most — never pushed over the other device\'s work', async () => {
    const srv = clockAhead()
    h.refuse.add('opengym-state.json')
    h.refuse.add('opengym-state-owner.json')
    let useStore = await freshStore()
    await useStore.getState().boot()

    useStore = await freshStore()
    await useStore.getState().boot()
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w-other'])
    expect(ids(useStore.getState().S.workouts)).toEqual(['w1', 'w-other'])
  })
})

describe('a token the server renews', () => {
  it('is saved to the pairing file at boot and carried by every request after it', async () => {
    pairedPhone()
    const srv = serverWith(SERVER_STATE)
    h.server = (path, method, init) => (path === '/api/me' ? json(200, { user: USER, token: 'TOKEN-RENEWED' }) : srv.handle(path, method, init))
    const useStore = await freshStore()
    await useStore.getState().boot()

    expect(readFile('opengym-remote.json')).toEqual({ mode: 'remote', base: BASE, token: 'TOKEN-RENEWED', user: USER })
    h.calls = []
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) })
    await useStore.getState().pushState()
    expect(serverCalls()).toEqual([expect.objectContaining({ method: 'PUT', auth: 'Bearer TOKEN-RENEWED' })])
  })

  it('an answer without one leaves the pairing as it was', async () => {
    pairedPhone()
    serverWith(SERVER_STATE)
    const useStore = await freshStore()
    await useStore.getState().boot()
    expect(readFile('opengym-remote.json')).toMatchObject({ token: 'TOKEN-OLD' })
    expect(serverCalls().every(c => c.auth === 'Bearer TOKEN-OLD')).toBe(true)
  })
})

describe('a request that never answers', () => {
  it('gives up after its timeout: the change stays owed, the phone says it is offline, and the next push goes out', async () => {
    pairedPhone()
    const srv = serverWith(SERVER_STATE)
    const useStore = await freshStore()
    await useStore.getState().boot()
    h.server = () => new Promise(() => {})   // a black-holed connection: no answer, no error
    useStore.getState().update(s => { s.workouts.push(workout('w2', '2026-09-15')) }, false)
    const push = useStore.getState().pushState()
    await sleep(61000)
    await push
    expect(useStore.getState().sync).toMatchObject({ status: 'offline', pending: true, lastError: { status: 0, code: 'timeout' } })
    expect(localStorage.getItem('gym_dirty')).toBe('1')

    h.server = srv.handle
    await useStore.getState().pushState()
    expect(ids(srv.doc.workouts)).toEqual(['w1', 'w2'])
    expect(useStore.getState().sync.status).toBe('ok')
  })
})

describe('the first-start permission steps (views/PermissionSteps.jsx)', () => {
  const firstLaunch = async () => {
    h.files.clear(); localStorage.clear()
    const useStore = await freshStore()
    await useStore.getState().boot()
    expect(useStore.getState().needsMobileOnboarding).toBe(true)
    expect(useStore.getState().permSteps).toBe(false)
    return useStore
  }

  it('are due once "Use on this device" is picked', async () => {
    const useStore = await firstLaunch()
    await useStore.getState().chooseLocalMode()
    expect(useStore.getState().needsMobileOnboarding).toBe(false)
    expect(useStore.getState().permSteps).toBe(true)
    useStore.getState().finishPermSteps()
    expect(useStore.getState().permSteps).toBe(false)
  })

  it('are due once pairing from the first-launch screen has finished', async () => {
    const useStore = await firstLaunch()
    serverWith(SERVER_STATE)
    await useStore.getState().connectToServer('gym.example.com', 'ABCD2345', vi.fn(async () => false))
    expect(useStore.getState().needsMobileOnboarding).toBe(false)
    expect(useStore.getState().permSteps).toBe(true)
  })
})

// Install the real readiness subscription before boot selects the authoritative copy.
describe('a paired workout on recreation', { timeout: 30000 }, () => {
  const key = 'gym_state_v1'
  const mirror = () => readFile('opengym-state.json')
  const owner = () => readFile('opengym-state-owner.json')
  const primary = () => JSON.parse(localStorage.getItem(key))
  let stub, files, listeners, refused, writes, srv, setNav

  beforeAll(async () => {
    stub = await import('./useUI.js')
    vi.doUnmock('./useUI.js')
  })
  afterAll(() => {
    vi.doMock('./useUI.js', () => stub)
    vi.resetModules()
  })

  beforeEach(async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    files = (await import('@capacitor/filesystem')).Filesystem
    files.rename = vi.fn(async ({ directory, from, to }) => {
      h.files.set(directory + '/' + to, h.files.get(directory + '/' + from))
      h.files.delete(directory + '/' + from)
    })
    // happy-dom binds setItem on first access. Instrument a fresh instance before pairing.
    vi.stubGlobal('localStorage', new Storage())
    listeners = [window, document].map(target => [target, vi.spyOn(target, 'addEventListener')])
    refused = null
    writes = []
    const write = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (name, value) {
      if (name === refused) throw new DOMException('quota', 'QuotaExceededError')
      if (name === key) writes.push(JSON.parse(value))
      return write.call(this, name, value)
    })
    pairedPhone()
    srv = serverWith(SERVER_STATE)
  })

  // An old page cannot flush, advance timers or react to events on the new one.
  function detach() {
    const now = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(now)
    for (const [target, spy] of listeners) {
      for (const args of spy.mock.calls) target.removeEventListener(...args)
      spy.mockClear()
    }
  }

  afterEach(() => {
    detach()
    setNav?.(() => {})
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete files.rename
  })

  async function phone() {
    detach()
    writes.length = 0
    const work = localStorage.getItem('gym_work')
    const store = await freshStore()
    const { useUI, WORK_KEY, REST_KEY } = await import('./useUI.js')
    const sheets = await import('../sheets.jsx')
    const { changeSet, toggleLogged } = await import('../lib/live-logging.ts')
    const { recordCompletion } = await import('../lib/supersetFlow.js')
    const state = () => store.getState().S
    const ui = useUI.getState
    expect(store.getState().ready).toBe(false)
    expect(writes).toHaveLength(0)
    expect(ui().work).toBeNull()
    expect(localStorage.getItem(WORK_KEY)).toBe(work)
    await store.getState().boot()
    await sleep(0)
    expect(store.getState().ready).toBe(true)
    const start = (slot, extra = {}) => {
      store.getState().update(s => {
        Object.assign(s, { routines: [{ id: 'main', name: 'Main', ex: [slot] }], workoutView: 'cards', ...extra })
      })
      sheets.beginWorkout(['main'])
    }
    const log = (i, fields = {}, side) => store.getState().update(s => {
      const e = s.active.entries[0]
      for (const [field, value] of Object.entries(fields)) expect(changeSet(s, e, i, field, value, side)).toBe(true)
      expect(toggleLogged(s, e, i, side)).toBe(true)
      recordCompletion(s, 0, i, side)
    })
    return { store, state, ui, sheets, start, log, WORK_KEY, REST_KEY }
  }

  it('keeps an owed mirror across a refused plan join and a missed read, then syncs the correction', async () => {
    const { materialize } = await import('../lib/exercise-groups.ts')
    const lat = { id: '2330', prog: 'adp' }
    const range = { sets: 3, repsMin: 10, reps: 15 }
    const single = { id: 'solo', name: 'Solo', ex: [{ ...lat, ...range }] }
    const triple = { id: 'group', name: 'Triple', ex: [{ id: '0017', ...range, prog: 'adp', members: [{ id: '0652' }, lat] }] }
    const left = { ...clone(DEF), _ts: 3000, routines: [single], workouts: [workout('L', '2026-09-15')] }
    const stages = { [JSON.stringify([materialize(left, triple).ex[0].group.context, 2])]: { earned: true, _ts: 1800 } }
    const right = { ...SERVER_STATE, _ts: 2000, _rev: 7, _wid: 'remote', routines: [triple], workouts: [workout('R', '2026-09-14')], groupStages: stages }
    pairedPhone({ mirror: left, synced: false })
    localStorage.setItem('gym_state_wid', 'older')
    localStorage.removeItem('gym_sync')
    localStorage.setItem('gym_dirty', '1')
    srv = serverWith(right)
    const p = await phone()
    const sync = () => p.store.getState().sync
    const requests = () => serverCalls().filter(c => c.url === BASE + '/api/data').map(c => c.method)
    const retained = () => {
      expect(sync()).toMatchObject({ status: 'error', lastSynced: 0, pending: true, lastError: {
        code: 'plan', issue: { kind: 'reserved', id: '2330', range: [10, 15] },
      } })
      expect(localStorage.getItem('gym_sync')).toBeNull()
      expect(localStorage.getItem('gym_dirty')).toBe('1')
      expect(srv.doc).toEqual(right)
      for (const s of [p.state(), primary(), mirror()]) {
        expect(s.routines).toEqual([single])
        expect(ids(s.workouts)).toEqual(['L'])
      }
    }
    retained()
    const { conflictMessage } = await import('../lib/exercise-groups.ts')
    const { _setLangState } = await import('../lib/i18n-core.ts')
    const issue = sync().lastError.issue
    expect(conflictMessage(issue)).toMatch(/^Solo · .*pull.?down.* at 10–15 conflicts with Triple\./i)
    try {
      _setLangState('pl', (await import('../locales/pl.js')).default, null, { 2330: 'Ściąganie drążka' }, false)
      expect(conflictMessage(issue)).toMatch(/^Solo · Ćwiczenie Ściąganie drążka w zakresie 10–15 koliduje z planem Triple\./i)
    } finally { _setLangState('en', {}) }

    const responses = []
    h.server = (path, method, init) => {
      if (path === '/api/data' && method === 'GET' && !responses.length) {
        responses.push('offline')
        throw new TypeError('offline')
      }
      const reply = srv.handle(path, method, init)
      if (path === '/api/data') responses.push(reply.status)
      return reply
    }
    await p.store.getState().syncNow()
    expect(sync().offline).toBe(true)
    p.store.getState().update(s => { s.restSec++ })
    await sleep(3500)
    expect(requests()).toEqual(['GET', 'GET', 'PUT'])
    expect(responses).toEqual(['offline', 409])
    expect(srv.puts[0]).toMatchObject({ baseRev: 0, state: { routines: [single] } })
    retained()
    p.store.getState().update(s => { Object.assign(s.routines[0].ex[0], { repsMin: 8, reps: 12 }) })
    await p.store.getState().syncNow()
    await sleep(2000)
    expect(requests().slice(3)).toEqual(['GET', 'PUT'])
    expect(responses.slice(2)).toEqual([200, 200])
    expect(srv.puts[1]).toMatchObject({ baseRev: 7, baseWid: 'remote' })
    expect(sync()).toMatchObject({ status: 'ok', pending: false })
    expect(localStorage.getItem('gym_dirty')).toBeNull()
    expect(JSON.parse(localStorage.getItem('gym_sync')).rev).toBe(8)
    expect(srv.doc).not.toHaveProperty('active')
    for (const s of [p.state(), primary(), mirror(), srv.doc]) {
      expect(ids(s.routines).sort()).toEqual(['group', 'solo'])
      expect(s.routines.find(r => r.id === 'solo').ex[0]).toMatchObject({ id: '2330', repsMin: 8, reps: 12 })
      expect(materialize(s, s.routines.find(r => r.id === 'group')).ex[0].id).toBe('0652')
      expect(ids(s.workouts).sort()).toEqual(['L', 'R'])
      expect(s.groupStages).toEqual(stages)
    }
  })

  async function qualifyingWorkout() {
    const p = await phone()
    setNav = (await import('../lib/nav.js')).setNav
    const { todayISO } = await import('../lib/format.ts')
    const group = { id: '0017', sets: 2, repsMin: 18, reps: 20, side: true, prog: 'adp',
      members: [{ id: '0652' }, { id: '2330', prog: 'adp' }] }
    p.store.getState().update(s => {
      s.routines = [{ id: 'main', name: 'Main', ex: [group, { id: '0025', sets: 1, reps: 8 }] }]
      s.stackWeights = { '0017': { weights: [5, 10, 15] } }
      s.sessionTargets = { today: { rid: 'main', unit: 'kg', d: todayISO(), ex: [{ id: '0025', rows: [{ w: 40, r: 8 }] }] } }
    })
    p.sheets.beginWorkout(['main'], 80)
    for (const i of [0, 1]) {
      p.log(i, { w: 5, r: 10 }, 'R')
      p.log(i, { r: 10 }, 'L')
    }
    expect(p.state().active.entries[1].sessionTarget.id).toBe('today')
    expect(p.state().active.entries[0].sets.slice(0, 2).map(r => r.floor)).toEqual([5, 5])
    p.ui().startRest(90, 0, { forSet: 1 })
    expect(p.ui().timer.left).toBe(90)
    const navigate = vi.fn()
    setNav(navigate)
    const backup = vi.spyOn(p.store.getState(), 'autoBackupNow')
    const beep = vi.spyOn(await import('../lib/sound.js'), 'beep')
    return { ...p, navigate, backup, beep, before: p.state(), id: p.state().active.id }
  }

  it.each(['save', 'discard'])('retains active work on a real primary refusal and retries %s once', async action => {
    const p = await qualifyingWorkout()
    const stored = primary()
    expect(stored.active.entries[0].sets[1].loadReason).toMatchObject({ kind: 'adp', selected: 5, source: { set: 1, w: 5 } })
    expect(stored.active.entries[1].sets[0].loadReason).toEqual({ kind: 'session', selected: 40 })
    const finish = action === 'save' ? p.sheets.finishWorkoutNow : p.sheets.discardWorkoutNow
    refused = key
    finish()
    expect(p.state()).toBe(p.before)
    expect(primary()).toEqual(stored)
    expect(p.state().sessionTargets.today.used).toBeUndefined()
    expect(p.state().exWeights['0017']).toBeUndefined()
    expect(localStorage.getItem('gym_watch_discarded')).toBeNull()
    expect(p.ui().timer.left).toBe(90)
    expect(p.navigate).not.toHaveBeenCalled()
    expect(p.backup).not.toHaveBeenCalled()
    expect(p.beep).not.toHaveBeenCalled()
    refused = null
    if (action === 'save') {
      const retry = p.ui().sheets.at(-1)
      expect(retry.render(() => {}).props.message).toContain('Your workout is still open.')
      p.ui().closeSheet(retry.id)
      const { changeSet } = await import('../lib/live-logging.ts')
      p.store.getState().update(s => { expect(changeSet(s, s.active.entries[0], 1, 'r', 9, 'R')).toBe(true) })
      finish()
      expect(primary().workouts.find(w => w.id === p.id).entries[0].sets[1].sides.R.r).toBe(9)
      expect(primary().sessionTargets.today.used).toBe(p.id)
      expect(p.backup).toHaveBeenCalledOnce()
      expect(p.ui().sheets.at(-1).render(() => {}).props.awards).toEqual([])
    } else {
      expect(p.ui().toastMsg).toContain('Your workout is still open.')
      finish()
      expect(JSON.parse(localStorage.getItem('gym_watch_discarded'))).toEqual([{ id: p.id, at: Date.now() }])
      expect(p.navigate).toHaveBeenCalledExactlyOnceWith('/home')
      expect(primary().sessionTargets.today.used).toBeUndefined()
    }
    expect(ids(primary().workouts)).toEqual(action === 'save' ? ['w1', p.id] : ['w1'])
    expect(primary().groupStages).toEqual({})
    expect(primary().active).toBeNull()
    expect(JSON.stringify(primary())).not.toMatch(/loadReason|openingReason|loadBasis/)
    expect(p.ui().timer).toBeNull()
  })

  it('publishes once when only the write ID fails and joins a remote change after recreation before upload', async () => {
    const p = await qualifyingWorkout()
    p.sheets.finishWorkoutSheet()
    const save = p.ui().sheets.at(-1).render(() => {}).props.sections[0].items[0].onClick
    refused = 'gym_state_wid'
    save()
    save()
    const saved = primary()
    expect(saved.active).toBeNull()
    expect(saved.sessionTargets.today.used).toBe(p.id)
    expect(ids(saved.workouts)).toEqual(['w1', p.id])
    expect(saved.workouts.at(-1)).toMatchObject({ mass: 80, prs: ['0017'], entries: [{ id: '0017', topW: 5 }] })
    expect(saved.exWeights['0017'].w).toBe(5)
    expect(Object.keys(saved.groupStages)).toHaveLength(1)
    expect(p.ui().timer).toBeNull()
    expect(p.backup).toHaveBeenCalledOnce()
    expect(p.beep).toHaveBeenCalledTimes(3)
    expect(p.ui().sheets).toHaveLength(1)
    expect(p.ui().sheets[0].render(() => {}).props.awards).toEqual([['0017', '0652']])
    expect(localStorage.getItem('gym_sync')).toBeNull()
    expect(localStorage.getItem('gym_dirty')).toBe('1')
    expect(srv.puts).toHaveLength(0)
    refused = null
    srv.doc.workouts.push(workout('remote', '2026-09-20'))
    srv.doc._rev++
    const recovered = await phone()
    await sleep(900)
    expect(srv.puts.at(-1).baseRev).toBe(6)
    expect(srv.puts.at(-1).state.active).toBeFalsy()
    expect(srv.doc).not.toHaveProperty('active')
    expect(recovered.ui().sheets).toEqual([])
    const again = await phone()
    expect(again.ui().sheets).toEqual([])
    for (const copy of [srv.doc, recovered.state(), again.state()]) {
      expect(ids(copy.workouts).sort()).toEqual(['remote', 'w1', p.id].sort())
      expect(copy.groupStages).toEqual(saved.groupStages)
      expect(copy.active).toBeFalsy()
      expect(JSON.stringify(copy)).not.toMatch(/loadReason|openingReason|loadBasis/)
    }
    expect(localStorage.getItem('gym_dirty')).toBeNull()
    again.sheets.beginWorkout(['main'], 80)
    const next = again.state().active.entries[0]
    expect(next.id).toBe('0652')
    expect(next.loadBasis).not.toBe('assistance')
    expect(next.sets[0].loadReason).not.toMatchObject({ kind: 'adp', selected: 5 })
  })

  it('routes the current idle prompt to Finish and a gym-leave Discard to confirmation', async () => {
    const p = await phone()
    const { useUI } = await import('./useUI.js')
    const { openForgottenPrompt } = await import('../components/ForgottenPrompt.jsx')
    const { startForgotten, noteLeftGym } = await import('../lib/forgotten-phone.js')
    p.start({ id: '2330', sets: 2, reps: 10 })
    p.log(0, { w: 40, r: 9 })
    const before = p.state().active
    vi.setSystemTime(Date.now() + 46 * 60000)
    const stop = startForgotten({ useStore: p.store, useUI, gymOn: () => true, openPrompt: openForgottenPrompt(useUI),
      finish: p.sheets.finishWorkoutSheet, discard: p.sheets.discardWorkout })
    const top = () => p.ui().sheets.at(-1).render(() => {}).props
    try {
      expect(top().state).toBe('ask')
      top().onFinish()
      expect(top().sections[0].items.map(x => x.label)).toEqual(['Finish and save', 'Continue workout'])
      p.ui().closeAll()
      vi.setSystemTime(Date.now() + 60000)
      noteLeftGym(Date.now())
      expect(top().state).toBe('left')
      top().onDiscard()
      expect(top().title).toBe('Discard workout?')
      expect(p.state().active).toBe(before)
      expect(primary().active.entries[0].sets[0]).toMatchObject({ done: true, w: 40, r: 9 })
    } finally { stop() }
  })

  it.each(['Undo', 'valid', 'other user', 'other workout'])('restores the emitted hold only on its authoritative owner and row (%s)', async mode => {
    const first = await phone()
    first.start({ id: '10565', mode: 'time', sets: 2, sec: 32 }, { timerFlash: true, timedSetOvertime: false })
    first.log(0)
    const older = localStorage.getItem(key)
    const { active } = first.state()
    first.ui().startWork(32, 'Hold', null, { idx: 0, i: 1, id: active.entries[0].id })
    const emitted = JSON.parse(localStorage.getItem(first.WORK_KEY))
    expect(emitted).toMatchObject({ total: 32, owner: { workout: active.id, idx: 0, i: 1, session: { uid: USER.id, server: BASE } } })
    if (mode === 'Undo') first.log(0)
    else first.store.getState().update(s => { s.active.name = 'Newer copy' })
    await sleep(900)
    expect(mirror()._ts).toBeGreaterThan(JSON.parse(older)._ts)
    expect(owner()).toEqual({ owner: USER.id, ts: mirror()._ts })
    expect(mirror().active).toEqual(primary().active)
    const newer = mirror().active
    if (mode === 'other user') emitted.owner.session.uid = 'other'
    if (mode === 'other workout') emitted.owner.workout = 'other'
    if (mode.startsWith('other')) localStorage.setItem(first.WORK_KEY, JSON.stringify(emitted))
    localStorage.setItem(key, older)
    vi.setSystemTime(emitted.endsAt + 2000)
    const second = await phone()
    expect(writes[0].active).toEqual(newer)
    const a = second.state().active
    const rows = a.entries[0].sets
    expect(Date.now()).toBe(emitted.endsAt + 2000)
    expect(rows[0].done).toBe(mode !== 'Undo')
    if (mode === 'valid') {
      expect(a.name).toBe('Newer copy')
      expect(rows[1]).toMatchObject({ held: true, done: true, sec: 32, at: emitted.endsAt })
      expect(writes.filter(s => s.active.entries[0].sets[1].done)).toHaveLength(1)
    } else if (mode === 'Undo') {
      expect(rows[1]).toMatchObject({ held: true, done: false, sec: 32, planSec: 32 })
      expect(rows[1].at).toBeUndefined()
      second.sheets.swapActiveWorkoutExercise(0)
      expect(second.ui().sheets).toEqual([])
    } else expect(a).toEqual(newer)
    expect(primary().active).toEqual(a)
    expect(localStorage.getItem(first.WORK_KEY)).toBeNull()
    expect(second.ui()).toMatchObject({ timerFlashId: 0, timer: null, work: null, countIn: null, sheets: [] })
    expect(second.state().workouts.map(w => w.id)).toEqual(['w1'])
    const third = await phone()
    expect(third.state().active).toEqual(a)
    expect(third.ui()).toMatchObject({ timer: null, work: null, countIn: null })
  })

  it('rebinds an unexpired hold and retains an actual four-second interruption against 32', async () => {
    const first = await phone()
    first.start({ id: '10565', mode: 'time', sets: 2, sec: 32 })
    first.ui().startWork(32, 'Hold', null, { idx: 0, i: 0, id: '10565' })
    const { owner, endsAt } = first.ui().work
    await sleep(0)
    vi.setSystemTime(endsAt - 28000)
    const next = await phone()
    expect(next.ui().work).toMatchObject({ endsAt, left: 28 })
    expect(next.ui().work.owner.session).not.toBe(owner.session)
    expect(next.ui().work.owner.session).toBe(next.store.getState().ownerSession())
    next.ui().abandonWork()
    expect(primary().active.entries[0].sets[0]).toMatchObject({ done: false, sec: 4, planSec: 32, held: true })
    expect(localStorage.getItem(next.WORK_KEY)).toBeNull()
  })

  it.each([['Save', 15, 14, 26], ['Skip', 15, 14, 27.5], ['Skip', 9, 9, 30]])('mirrors a resolved %s after R%i/L%i before debounce', async (action, right, left, weight) => {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const p = await phone()
    p.start({ id: '0017', side: true, sets: 2, repsMin: 16, reps: 24, prog: 'adp' },
      { stackWeights: { '0017': { weights: [5, 26, 27.5, 30, 80] } } })
    p.log(0, { w: 30, r: right }, 'R')
    await sleep(0)
    expect(mirror().active.entries[0].sets[0].sides.R.done).toBe(true)

    // The first write already captured 'pending'. Only a distinct write can publish the answer.
    const rename = files.rename.getMockImplementation()
    const held = Promise.withResolvers()
    files.rename.mockClear().mockImplementationOnce(async args => { await held.promise; await rename(args) })
    p.log(0, { r: left }, 'L')
    await sleep(0)
    const pending = localStorage.getItem(key)
    expect(readFile('opengym-state.next.json').active.massPrompt).toBe('pending')
    const { active } = p.state()
    const start = Date.now()
    p.sheets.bwSheet({ approxFor: { id: active.id, owner: p.store.getState().ownerSession() } })
    const sheet = p.ui().sheets.at(-1)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    try {
      await act(async () => root.render(sheet.render(() => {})))
      const input = host.querySelector('input')
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, '80')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.blur()
      })
      const answer = () => act(() => [...host.querySelectorAll('button')].find(b => b.textContent === action).click())
      refused = key
      answer()
      expect(p.state().active).toBe(active)
      expect(input.value).toBe('80')
      expect(p.ui().toastMsg).toContain('still open')
      expect(localStorage.getItem(key)).toBe(pending)
      refused = null
      answer()
    } finally {
      act(() => root.unmount())
      host.remove()
      held.resolve()
    }
    await sleep(0)
    expect(Date.now()).toBe(start)
    expect(srv.puts).toHaveLength(0)
    expect(files.rename.mock.calls.map(([a]) => a.to)).toEqual([
      'opengym-state.json', 'opengym-state-owner.json', 'opengym-state.json', 'opengym-state-owner.json',
    ])
    const resolved = mirror()
    expect(owner()).toEqual({ owner: USER.id, ts: resolved._ts })
    expect(resolved._ts).toBeGreaterThan(JSON.parse(pending)._ts)
    expect(resolved.active).toEqual(primary().active)
    expect(resolved.active).toMatchObject({ massPrompt: 'answered', mass: action === 'Save' ? 80 : null })
    const [fact, next] = resolved.active.entries[0].sets
    expect(fact.loadReason).toEqual(JSON.parse(pending).active.entries[0].sets[0].loadReason)
    expect(next.loadReason).toMatchObject({ kind: 'adp', selected: weight, source: { set: 1, r: left, w: 30 } })
    expect(next.loadReason.source.side).toBe(left < right ? 'L' : undefined)
    expect(fact.sides).toMatchObject({ R: { w: 30, r: right, done: true }, L: { w: 30, r: left, done: true } })
    for (const part of Object.values(next.sides)) expect(part).toMatchObject({ w: weight, r: left === 9 ? 9 : 12 })
    localStorage.setItem(key, pending)
    const recovered = await phone()
    expect(writes[0].active).toEqual(resolved.active)
    expect(recovered.state().active).toEqual(resolved.active)
    expect(recovered.state().bodyweight.map(b => b.w)).toEqual(action === 'Save' ? [80] : [])
    recovered.log(0, {}, 'L')
    recovered.log(0, {}, 'L')
    expect(recovered.state().active.massPrompt).toBe('answered')
    await sleep(0)
  })
})
