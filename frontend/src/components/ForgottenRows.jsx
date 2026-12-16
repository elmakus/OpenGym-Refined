// Settings → Workout → Forgotten workouts (lib/forgotten-workout.js), this device only.
import { useState } from 'react'
import { t } from '../lib/i18n.js'
import { readForgottenPrefs, writeForgottenPrefs, leaveGymOn, ASK_CHOICES, gymReminderOn } from '../lib/forgotten-workout.js'
import { Row, Section, SelectRow, Switch } from './ui.jsx'
import { useStore } from '../store/useStore.js'

export const askLabel = m => (m ? t('{0} min', m) : t('Off'))

export default function ForgottenRows({ mobile = true }) {
  const [p, setP] = useState(readForgottenPrefs)
  const set = patch => {
    setP(writeForgottenPrefs(patch))
    // The native gym reminder keeps the switch and the words with its status: told again now.
    import('../lib/gym-reminder.js').then(m => m.pushGymStatus(useStore.getState().S, true)).catch(() => {})
  }
  const gym = gymReminderOn()
  return <Section title={t('Forgotten workouts')}
    footer={t('Your workout stays open until you save or discard it.')}>
    <SelectRow icon="clock" iconTint="var(--orange)" title={t('Ask “Still training?”')} sheetTitle={t('Ask “Still training?”')}
      value={p.askMin} onChange={v => set({ askMin: v })}
      options={ASK_CHOICES.map(m => ({ value: m, label: askLabel(m), subtitle: m === 45 ? t('The default. Long enough for a chat at the water fountain.') : null }))} />
    {mobile && <Row icon="mapPin" iconTint="var(--green)" title={t('Ask when I leave the gym')}
      subtitle={gym ? t('Looks like you left the gym') : t('Needs the gym reminder: {0}.', [t('Settings'), t('Reminders'), t('Gym reminder')].join(' › '))}>
      <Switch aria-label={t('Ask when I leave the gym')} checked={leaveGymOn(p, gym)} disabled={!gym}
        onChange={v => set({ leaveGym: v })} />
    </Row>}
  </Section>
}
