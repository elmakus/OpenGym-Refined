// "Still training?" and "Looks like you left the gym" (lib/forgotten-phone.js, which opens and
// closes this card): the in-app side of Settings → Workout → Forgotten workouts.
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

export function ForgottenPrompt({ state, copy, onFinish, onKeep, onDiscard }) {
  const left = state === 'left'
  return <div className="fgt" data-forgotten={state} role="alertdialog" aria-labelledby="fgt-t" aria-describedby="fgt-s">
    <div className="fgt-i" aria-hidden="true"><Icon name={left ? 'mapPin' : 'clock'} /></div>
    <h3 id="fgt-t">{left ? copy.leftTitle : copy.askTitle}</h3>
    <p id="fgt-s" className="fgt-s">
      {left ? copy.leftBody : copy.askBody}
    </p>
    <div className="fgt-b">
      {left
        ? <>
          <Button variant="primary" icon="flag" onClick={onFinish}>{copy.finishNow}</Button>
          <Button variant="tinted" onClick={onKeep}>{copy.keep}</Button>
          <Button variant="plain" className="danger" onClick={onDiscard}>{copy.discard}</Button>
        </>
        : <>
          <Button variant="primary" onClick={onKeep}>{copy.keep}</Button>
          <Button variant="tinted" icon="flag" onClick={onFinish}>{copy.finish}</Button>
        </>}
    </div>
  </div>
}

/** For lib/forgotten-phone.js: opens the card over whatever is on screen. */
export const openForgottenPrompt = useUI => props =>
  useUI.getState().openSheet(() => <ForgottenPrompt {...props} />, { kind: 'center' })
