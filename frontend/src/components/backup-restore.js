// What happens to a backup once it is read (Settings → Data & backup → Import backup, and Restore
// from WebDAV, #582): the server is asked first whether the profile has workouts the backup does
// not, and the person chooses to replace or to merge; with nothing at stake, one confirm. Kept in
// one place so both ways in ask the very same questions.
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { menuSheet, confirmSheet } from '../sheets.jsx'
import { syncMedia } from '../lib/media-sync.js'
import { limitsFrom } from '../lib/media-limits.js'

/** `read`: what lib/backup-media.js readBackupFile answered. `onDone` after the import. */
export async function confirmBackupImport(read, { onDone, owner } = {}) {
  const toast = m => useUI.getState().toast(m)
  const { importConflict, importBackup } = useStore.getState()
  const failed = e => toast(e?.issue ? e.message : t('Couldn’t verify the profile. Try importing the backup again.'))
  let check
  try { check = await importConflict(read.state, owner) } catch (e) { failed(e); return }
  const storeMedia = read.files.length ? async current => {
    const { storeBackupMedia } = await import('../lib/backup-media.js')
    if (current()) await storeBackupMedia(read.files, { limits: limitsFrom(useStore.getState().config), current })
  } : null
  const apply = async merge => {
    try { await importBackup(read.state, { check, merge, storeMedia }) }
    catch (e) { failed(e); return }
    if (storeMedia) syncMedia({ force: true })
    toast(t('Backup imported'))
    onDone?.()
  }
  if (check.workouts || check.plan) {
    const here = check.here || 0
    const n = check.workouts - here
    const subtitle = [
      n && t(n === 1
        ? 'The server has 1 workout that is not in this backup, logged since it was made or on another device. Replacing deletes it.'
        : 'The server has {0} workouts that are not in this backup, logged since it was made or on another device. Replacing deletes them.', n),
      here && t(here === 1 ? 'This device has 1 workout that is not in this backup. Replacing deletes it.'
        : 'This device has {0} workouts that are not in this backup. Replacing deletes them.', here),
      check.plan && t('Plans or earned stages differ. Replace uses only the backup. Merge adds compatible plans and stages, giving the backup priority.'),
    ].filter(Boolean).join(' ')
    menuSheet({
      title: t('Import backup?'), subtitle,
      items: [
        { icon: 'trash', label: t('Replace anyway'), danger: true, onClick: () => apply(false) },
        { icon: 'merge', label: t('Merge them in'), onClick: () => apply(true) },
        { icon: 'xmark', label: t('Cancel'), onClick: () => {} },
      ],
    })
    return
  }
  confirmSheet({
    title: t('Import backup?'), message: t('This replaces all current data with the backup file.'), confirmText: t('Import'), danger: true,
    onConfirm: () => apply(false)
  })
}
