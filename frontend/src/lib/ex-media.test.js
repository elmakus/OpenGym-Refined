import { describe, it, expect } from 'vitest'
import { setExMedia, clearExMedia, serverTakesExMedia, serverTakesGallery } from './ex-media.js'
import { referencedHashes, stateMediaRefs, exerciseMediaOf, mediaOf } from './media-refs.js'
import { mergeStampedMap, STAMPED_MAPS } from './sync-merge.ts'
import { ownItems } from './shared-items.js'
import { buildPlanBundle } from './plan-share.js'

// Your own photo or video on a built-in exercise (#259, #534).
const ref = (c = 'a', extra = {}) => ({ kind: 'video', hash: c.repeat(64), mime: 'video/mp4', size: 1000, width: 720, height: 1280, dur: 6, poster: { hash: 'f'.repeat(64), mime: 'image/webp', size: 100, width: 360, height: 640 }, ...extra })

describe('up to three private files per exercise, primary first', () => {
  it('sets a single file without migration, then a gallery; removal writes a tombstone', () => {
    const S = {}
    expect(setExMedia(S, '0025', ref(), 10)).toBe(true)
    expect(S.exMedia['0025']).toMatchObject({ show: 'own', m: { hash: 'a'.repeat(64) } })
    expect(S.exMedia['0025'].m.more).toBeUndefined()
    const m = ref('a', { more: [ref('b'), ref('c'), ref('d')] })
    expect(setExMedia(S, '0025', m, 11)).toBe(true)
    expect(S.exMedia['0025']._ts).toBe(11)
    expect(S.exMedia['0025'].m.more.map(v => v.hash)).toEqual(['b'.repeat(64), 'c'.repeat(64)])
    expect(clearExMedia(S, '0025', 12)).toBe(true)
    expect(S.exMedia['0025']).toEqual({ _ts: 12 })
    expect(exerciseMediaOf(S.exMedia['0025'].m)).toEqual([])
  })

  it('validates each slot independently, drops duplicates, audio and nested metadata', () => {
    const audio = { kind: 'audio', hash: 'b'.repeat(64), mime: 'audio/wav', size: 10, width: 1, height: 1 }
    expect(exerciseMediaOf(ref('a', { more: [audio, ref('a')] }))).toHaveLength(1)
    const raw = { hash: 'bad', more: [null, ref('c', { more: [ref('b')], gps: 3 })] }
    expect(mediaOf({ media: raw })).toEqual({ ...ref('c'), at: 0 })
    expect(exerciseMediaOf({ more: 'bad' })).toEqual([])
  })

  it('refuses what is not a picture or a clip', () => {
    const S = {}
    expect(setExMedia(S, '0025', { kind: 'audio', hash: 'b'.repeat(64), mime: 'audio/wav', size: 10, width: 1, height: 1 })).toBe(false)
    expect(setExMedia(S, '0025', { hash: 'nope' })).toBe(false)
    expect(setExMedia(S, '', ref())).toBe(false)
    expect(S.exMedia).toBeUndefined()
  })

  it('is offered locally, and signed in only where the server keeps it', () => {
    expect(serverTakesExMedia(null, null)).toBe(true)
    expect(serverTakesExMedia({ id: 'u' }, { media: { days: true } })).toBe(false)
    expect(serverTakesExMedia({ id: 'u' }, { media: { builtin: true } })).toBe(true)
    expect(serverTakesExMedia({ id: 'u' }, null)).toBe(false)
    expect(serverTakesGallery({ id: 'u' }, { media: { builtin: true } })).toBe(false)
    expect(serverTakesGallery({ id: 'u' }, { media: { exerciseGallery: true } })).toBe(true)
  })
})

describe('kept and synced like every other file of yours', () => {
  it('the files count as referenced, poster included, so the sync uploads them and no clean-up drops them', () => {
    const S = {}
    setExMedia(S, '0025', ref())
    expect(stateMediaRefs(S)).toHaveLength(1)
    expect([...referencedHashes(S)].sort()).toEqual(['a'.repeat(64), 'f'.repeat(64)])
  })

  it('two devices that each set one keep both; the later edit of one exercise wins', () => {
    expect(STAMPED_MAPS).toContain('exMedia')
    const a = {}, b = {}
    setExMedia(a, '0025', ref('a', { more: [ref('d'), ref('e')] }), 10)
    setExMedia(b, '0652', ref('b'), 11)
    clearExMedia(b, '0025', 1)
    const m = mergeStampedMap(a.exMedia, b.exMedia)
    expect(exerciseMediaOf(m['0025'].m).map(f => f.hash)).toEqual([ref('a').hash, ref('d').hash, ref('e').hash])
    expect(m['0652'].m.hash).toBe(ref('b').hash)
  })
})

describe('private: never shared on its own', () => {
  it('the community library offers none of it, and a plan file carries none of it', () => {
    const S = { routines: [{ id: 'r', name: 'A', ex: [{ id: '0025', sets: 3, reps: 8 }] }], customEx: [], workouts: [] }
    setExMedia(S, '0025', ref('a', { more: [ref('b')] }))
    S.customEx.push({ id: 'c1', n: 'Sample', media: ref('c', { more: [ref('d')] }) })
    S.routines[0].ex.push({ id: 'c1', sets: 2, reps: 8 })
    const types = ['exercise', 'plan', 'photo', 'formvideo', 'progress', 'sound', 'equipment', 'tip', 'look', 'measures']
    const shared = JSON.stringify(types.flatMap(type => ownItems(S, type)))
    expect(shared).toContain('c'.repeat(64)) // only the explicitly shareable primary
    for (const h of ['a', 'b', 'd']) {
      expect(shared).not.toContain(h.repeat(64))
      expect(JSON.stringify(buildPlanBundle(S, 'x'))).not.toContain(h.repeat(64))
    }
  })
})
