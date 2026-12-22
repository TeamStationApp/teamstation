import React from 'react'
import { Platform } from 'react-native'

/**
 * On the web, a username and password a person signs in with or saves sit in
 * a real `<form>`.
 *
 * Safari pairs a password with its username by the form both fields belong
 * to: with only `div`s around them, its Save Password sheet comes up with an
 * empty User Name, so the saved password is offered to nobody. The form only
 * groups the fields: `display: contents` keeps it out of the card's layout,
 * `noValidate` keeps the browser's own e-mail check out of the way, and a
 * submit — a password manager filling and submitting it — runs `onSubmit`
 * instead of loading a page. `onSubmit` holds to what the form's button
 * allows, since a password manager does not look at the button.
 *
 * `HTMLFormElement.submit()` fires no submit event, so a filler that calls it
 * would load the page again and lose what was typed. `method="dialog"` makes
 * that submit do nothing, as a form outside a dialog has nothing to close,
 * even for an extension calling it from its own isolated script world. A
 * caller in the page's world reaches this form's own `submit()`, which asks
 * for a submit the ordinary way, so `onSubmit` runs. (An
 * `action="javascript:void 0"` would not do: the CSP's `script-src` blocks
 * `javascript:` URLs, src/buildCsp.mjs.)
 *
 * A phone has no forms, and gets the fields exactly as they are.
 */
export function CredentialForm(props: {
  onSubmit: () => void
  children: React.ReactNode
}): React.ReactElement {
  if (Platform.OS !== 'web') return <>{props.children}</>
  return React.createElement(
    'form',
    {
      noValidate: true,
      method: 'dialog',
      style: { display: 'contents' },
      ref: routeSubmitThroughEvent,
      onSubmit: (event: React.SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault()
        props.onSubmit()
      }
    },
    props.children
  )
}

/** Makes `form.submit()` a `requestSubmit()`, which fires the submit event. */
function routeSubmitThroughEvent(form: HTMLFormElement | null): void {
  if (form == null) return
  form.submit = () => {
    form.requestSubmit()
  }
}
