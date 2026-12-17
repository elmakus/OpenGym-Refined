// The editor's part of a custom exercise's photo, GIF or video, and its link (CustomExForm in
// sheets.jsx). The row follows #295's picture field (horusglez) — the thumb of the draft, a
// tinted Add/Change and a ghost Remove — and the link field is #246's (Vaibhav159).
//
// A picked file is turned into what the state keeps right here (lib/media-ingest.js: re-encoded
// or scrubbed, hashed, with a poster) and put into the local store as pending before the form is
// saved. That order is safe: an abandoned draft's files are unreferenced and the local clean-up
// takes them after an hour; the server marks an upload that nothing references yet and keeps it
// for its grace period, so the state push landing after the upload changes nothing.
//
// The file input accepts image/* and video/* and nothing more specific: iOS converts a HEIC
// photo to JPEG only when the page does not explicitly ask for HEIC, and every format is checked
// on its bytes anyway.
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { nameIn } from '../lib/a11y-name.js'
import { EXERCISE_MEDIA_MAX, exerciseMediaOf, packExerciseMedia, fmtClip } from '../lib/media-refs.js'
import { serverTakesGallery } from '../lib/ex-media.js'
import { mediaStore } from '../lib/media-store.js'
import { MOBILE } from '../lib/mobile.js'
import { limitsFrom, fmtMB, MB } from '../lib/media-limits.js'
import { CustomThumb } from './CustomMedia.jsx'
import { Row, Button } from './ui.jsx'
import Icon from './Icon.jsx'

const toast = m => useUI.getState().toast(m)

// A write the local store refused for room — IndexedDB's quota (Firefox names it its own way), or
// a full phone under the file store. The file itself was fine; saying the browser cannot read it
// would send someone looking for a different file.
const noRoom = e => e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || /ENOSPC|no space left/i.test(String(e?.message || ''))

/** The sentence for a refused file (MediaError codes from lib/media-ingest.js), or for a device
 *  that had no room to keep it. */
export function mediaErrorText(e) {
  if (noRoom(e)) return t('There is no room left on this device for that file.')
  switch (e?.code) {
    case 'type': return t('That file type isn’t supported. Use a photo, a GIF, or an MP4, MOV or WebM video.')
    case 'too-large': return e.shrunk
      ? t('That video is still too big after squeezing it. Max {0} MB, so a shorter clip will fit.', fmtMB(e.mb))
      : t('That file is too big. Max {0} MB.', fmtMB(e.mb))
    case 'too-long': return t('That video is too long. Max {0} seconds.', e.sec)
    case 'photo-too-big': return t('That photo is too large to process on this device.')
    case 'offline': return t('You’re offline. Try again once you’re back online.')
    default: return t('This browser cannot read that file.')
  }
}

// The ingest is split off and loaded on first use. A failed load is not remembered here, so the
// next pick (back online) tries again.
const loadIngest = () => import('../lib/media-ingest.js').catch(() => {
  throw Object.assign(new Error('media ingest did not load'), { code: 'offline' })
})
/** A busy picker's button: how far a video's shrinking is (0 to 1), or that a file is being read. */
export const busyText = shrinking => (shrinking != null ? t('Shrinking the video… {0}%', Math.round(shrinking * 100)) : t('Loading…'))

// The video shrinker too (lib/video-shrink.js), only for a video worth shrinking.
const loadShrink = () => import('../lib/video-shrink.js').catch(() => null)

const KIND_ICON = { image: 'image', gif: 'play', video: 'play' }

/**
 * The picking half of a media field, shared by the custom-exercise editor and a workout's photos
 * and videos (WorkoutMedia.jsx) so both run the very same ingest and store path. pick(file)
 * turns a picked file into what the state keeps (lib/media-ingest.js: re-encoded or scrubbed,
 * hashed, with a poster), puts its files into the local store as pending, and resolves the
 * MediaRef — or null after it toasted why not. `note` is the dim line that says where the files
 * will live; `canAdd` is false where nothing could keep them (a server without media, or a
 * browser that cannot store them), `showAdd` false only where the button should not even show,
 * `storable` false where this browser cannot keep a file at all.
 */
export function useMediaPicker() {
  const user = useStore(s => s.user)
  const config = useStore(s => s.config)
  const [busy, setBusy] = useState(false)
  // 0 to 1 while a video is being made smaller before it is kept (lib/video-shrink.js), else null.
  const [shrinking, setShrinking] = useState(null)
  const [warning, setWarning] = useState(null)
  // Whether files picked here outlive the tab: false when IndexedDB is blocked and the store runs
  // in memory — then nothing is offered, since a saved exercise would point at nothing tomorrow.
  const [storable, setStorable] = useState(true)
  useEffect(() => {
    let alive = true
    mediaStore.ready().then(() => { if (alive) setStorable(mediaStore.persistent) }).catch(() => { if (alive) setStorable(false) })
    return () => { alive = false }
  }, [])
  // Signed in to a server that answered without a `media` block: it predates the feature or has
  // MEDIA_UPLOADS=0. Nothing would ever reach it. A config not known yet (an offline start) is
  // not that answer — a file picked then waits here and goes up once the server is reached. A
  // guest in the browser is on that same server, and what it picks would be owed and never sent
  // once it signs up; a phone in local mode has no server (a config left from an earlier pairing
  // says nothing about it).
  const serverLacks = (!!user || !MOBILE) && !!config && !config.media

  const pick = async (picked, current = () => true) => {
    let file = picked
    if (!file) return null
    setBusy(true)
    setWarning(null)
    try {
      // The ingest (decoders, canvas, the MP4 walk) only loads when someone picks a file.
      // Offline before that code was ever cached, the load fails: that is no fault of the file.
      const { ingestMediaFile } = await loadIngest()
      const limits = limitsFrom(config)
      // A big video is made smaller here first, with its progress on the button. Whatever goes
      // wrong there, the clip as it was is what the ingest gets.
      let shrunk = false
      const vs = await loadShrink()
      if (vs && vs.shouldShrink(file, limits)) {
        setShrinking(0)
        let last = 0
        const small = await vs.shrinkVideo(file, { limits, onProgress: p => { const r = Math.floor(p * 100); if (r !== last) { last = r; setShrinking(p) } } }).catch(() => null)
        setShrinking(null)
        if (small) { file = small; shrunk = true }
      }
      let out
      try { out = await ingestMediaFile(file, limits) } catch (e) { if (shrunk && e) e.shrunk = true; throw e }
      for (const b of out.blobs) {
        if (!current()) return null
        await mediaStore.put(b.hash, b.blob, { mime: b.mime, pending: true })
      }
      // A guest's or a local phone's copy is the only one: ask the browser not to evict it under
      // storage pressure. Best effort, and absent on plain http.
      if (!user) { try { globalThis.navigator?.storage?.persist?.()?.catch?.(() => {}) } catch { /* not offered */ } }
      if (out.warnings.includes('codec')) setWarning(t('This video may not play on every device. MP4 (H.264) plays everywhere.'))
      return out.media
    } catch (e) {
      toast(mediaErrorText(e))
      return null
    } finally {
      setBusy(false)
      setShrinking(null)
    }
  }
  // What a busy button says: how far the shrinking is, or that the file is being read.
  const busyLabel = busyText(shrinking)
  const note = !storable ? t('This browser cannot store photos or videos here.')
    : serverLacks ? t('Your server does not store photos and videos yet.')
      : !user ? t('Kept on this device only. Export with photos & videos keeps a copy.')
        : null
  return { pick, busy, busyLabel, shrinking, warning, setWarning, note, storable, showAdd: !serverLacks, canAdd: !busy && storable && !serverLacks }
}

// Both editors use the same ordered draft. A catalogue edit commits immediately;
// a custom exercise commits with the rest of its form.
export function ExerciseMediaField({ media, onChange, onBusy, builtin = false }) {
  const { pick, busy, busyLabel, warning, setWarning, note, showAdd, canAdd } = useMediaPicker()
  const gallery = useStore(s => serverTakesGallery(s.user, s.config))
  const [owner] = useState(useStore.getState().ownerSession)
  const fileRef = useRef(null)
  const target = useRef(null)
  const files = exerciseMediaOf(media)
  const cap = gallery ? EXERCISE_MEDIA_MAX : 1
  const locked = files.length > cap || busy
  const title = builtin ? t('Your photo or video') : t('Photo, GIF or video')

  // Hold all drafts until save/cancel, even in a form open past the GC grace period.
  useEffect(() => mediaStore.hold(exerciseMediaOf(media).flatMap(m => [m.hash, m.poster?.hash])), [media])
  useEffect(() => () => { target.current = null }, [])
  const commit = list => {
    const st = useStore.getState()
    if (!owner || owner !== st.ownerSession()) return
    if ((list.length > 1 || files.length > 1) && !serverTakesGallery(st.user, st.config)) return
    onChange(packExerciseMedia(list))
  }
  const choose = i => {
    target.current = { i, media }
    fileRef.current?.click()
  }
  const onFile = async ev => {
    const file = ev.target.files?.[0]
    ev.target.value = ''
    const req = target.current
    if (!req || req.reading || req.media !== media || !canAdd || locked || !file || req.i >= cap) return
    req.reading = true
    onBusy?.(true)
    const got = await pick(file, () => target.current === req && owner && owner === useStore.getState().ownerSession())
    if (target.current !== req) return
    target.current = null
    onBusy?.(false)
    if (!got) return
    if (files.some((m, i) => i !== req.i && m.hash === got.hash)) return toast(t('already added'))
    const next = files.slice()
    next[req.i] = got
    commit(next)
  }
  const moveUp = i => {
    const next = files.slice()
    next.splice(i - 1, 2, files[i], files[i - 1])
    commit(next)
  }
  const hint = builtin ? (files.length && !note ? t('Only you see it. It travels with your account.') : t('Show how you do it, on your own machine. Only you see it.'))
    : t('Optional. A picture makes it easier to spot in a list.')
  return <>
    <Row icon={builtin ? 'camera' : 'image'} iconTint="var(--blue)" title={title}
      subtitle={gallery ? hint + ' · ' + files.length + '/' + cap : hint}>
      {showAdd && files.length < cap && <Button variant="tinted" size="sm" icon="image" disabled={!canAdd}
        aria-label={nameIn(title, t('Add'))} onClick={() => choose(files.length)}>{t('Add')}</Button>}
    </Row>
    {files.map((m, i) => {
      const label = title + ' ' + (i + 1)
      const size = [m.dur != null && m.kind !== 'image' ? fmtClip(m.dur) : null, t('{0} MB', fmtMB(Math.max(0.1, m.size / MB), { fixed: true }))].filter(Boolean).join(' · ')
      return <Row key={m.hash} title={<span className="cmf-sub">
        <span className="cmf-thumb"><CustomThumb ex={{ custom: true, media: m }} /></span>
        {i + 1}{!i && files.length > 1 && ' · ' + t('Show first')}
      </span>} subtitle={<span className="cmf-sub"><Icon name={KIND_ICON[m.kind]} />{size}</span>}>
        <div className="cmf-act">
          {i > 0 && <Button variant="ghost" size="sm" icon="arrowUp" disabled={locked} title={t('Move up')}
            aria-label={nameIn(label, t('Move up'))} onClick={() => moveUp(i)} />}
          {showAdd && <Button variant="tinted" size="sm" disabled={locked || !canAdd}
            aria-label={nameIn(label, t('Change'))} onClick={() => choose(i)}>{t('Change')}</Button>}
          <Button variant="ghost" size="sm" icon="xmark" title={t('Remove')} disabled={locked}
            aria-label={nameIn(label, t('Remove'))} onClick={() => { setWarning(null); commit(files.filter((_, j) => j !== i)) }} />
        </div>
      </Row>
    })}
    <input ref={fileRef} type="file" accept="image/*,video/*" hidden onChange={onFile} />
    {busy && <div role="status" className="small dim cmf-note">{busyLabel}</div>}
    {warning && <div className="small dim cmf-note">{warning}</div>}
    {note && <div className="small dim cmf-note">{note}</div>}
  </>
}

export default function CustomMediaField({ media, url, onChange, onBusy }) {
  return <div className="cmf">
    <ExerciseMediaField media={media} onChange={m => onChange({ media: m })} onBusy={onBusy} />
    <input className="input cmf-link" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
      dir={url ? 'ltr' : undefined} placeholder={t('Video or guide link (optional)')}
      value={url || ''} onChange={e => onChange({ url: e.target.value })} />
  </div>
}
