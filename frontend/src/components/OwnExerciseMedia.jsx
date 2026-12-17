import { useStore } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { setExMedia, clearExMedia, serverTakesExMedia } from '../lib/ex-media.js'
import { isCustomEx } from '../lib/exercises.ts'
import { ExerciseMediaField } from './CustomMediaField.jsx'
import Icon from './Icon.jsx'

// Catalogue edits save immediately. Don't replace a gallery updated elsewhere while picking a file.
export default function OwnExerciseMedia({ ex }) {
  const entry = useStore(s => s.S.exMedia?.[ex?.id])
  const update = useStore(s => s.update)
  const enabled = useStore(s => serverTakesExMedia(s.user, s.config))
  if (!enabled || !ex || ex.missing || isCustomEx(ex)) return null
  const save = media => update(s => {
    if (JSON.stringify(entry) !== JSON.stringify(s.exMedia?.[ex.id])) return false
    return media ? setExMedia(s, ex.id, media) : clearExMedia(s, ex.id)
  }, true, (_, __, ok) => ok)
  return <div className="sect-b own-media">
    <ExerciseMediaField key={ex.id} media={entry?.m} builtin onChange={save} />
  </div>
}

export function OwnMediaFlip({ toStock, number, onClick }) {
  const suffix = toStock ? '' : ' ' + number
  return <button type="button" className="own-flip" data-swipe-ignore
    aria-label={(toStock ? t('Show the animation') : t('Show yours')) + suffix}
    onClick={e => { e.stopPropagation(); onClick() }}>
    <Icon name={toStock ? 'play' : 'camera'} />{toStock ? t('Animation') : t('Yours') + suffix}
  </button>
}
