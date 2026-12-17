// Your own photo, GIF or video on a built-in exercise (#259, #534, v1.4.5): the stock animation
// shows how the catalogue does it, yours shows how YOU do it on YOUR machine. Kept like the media
// of a custom exercise, up to three per exercise, and private: only your own devices ever see it.
//
//   S.exMedia = { '<exercise id>': { m: <MediaRef>, show: 'own' | 'stock', _ts }, … }
//
// One entry per exercise with the time it was last written, merged per key like day notes and
// day photos (lib/sync-merge.js STAMPED_MAPS, api/sync-stamps.js): two devices that each set one
// on a different exercise keep both. Taking one away writes a stamped empty entry (`{ _ts }`),
// never a deleted key, which would come straight back from the other device. A legacy `show`
// preference never overrides the primary file. The active workout holds its own local view.
//
// The files: media-refs.js stateMediaRefs and api/media.js referencedHashes walk exMedia, so the
// sync uploads them to your own folder on your server, the backups carry them and the clean-ups
// leave them be. A server from before would sweep them, so a signed-in app offers it only where
// GET /api/config says `media.builtin`. Nothing here is ever offered to the community library
// (lib/shared-items.js lists custom exercises and workout photos only), nor written into a plan
// file (lib/plan-share.js), nor handed to API tokens (api/tokens.js).
import { MOBILE } from './mobile.js'
import { exerciseMediaOf, packExerciseMedia } from './media-refs.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** Whether the server keeps this: none at all (local or a guest phone), or one that says so. */
export const serverTakesExMedia = (user, config) => !user || (!!config && !!config.media && config.media.builtin === true)

export const serverTakesGallery = (user, config) => (!user && (MOBILE || !config)) || config?.media?.exerciseGallery === true

/** Sets your media on exercise `id` (shown by default). False for a ref that is not a picture or clip. */
export function setExMedia(state, id, ref, now = Date.now()) {
  const m = packExerciseMedia(exerciseMediaOf(ref))
  if (!id || !m) return false
  const map = isMap(state.exMedia) ? state.exMedia : {}
  state.exMedia = { ...map, [id]: { m, show: 'own', _ts: now } }
  return true
}

/** Takes your media off exercise `id`, as a stamped empty entry so the removal syncs. */
export function clearExMedia(state, id, now = Date.now()) {
  const map = isMap(state.exMedia) ? state.exMedia : {}
  if (!map[id]) return false
  state.exMedia = { ...map, [id]: { _ts: now } }
  return true
}
