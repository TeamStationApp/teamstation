import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { fill, mount, press, settle, unmount } from '../../test/gameFormDom'
import { LoginScreen } from './LoginScreen'

const input = (label: string): HTMLInputElement => {
  const node = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )
  expect(node, label).not.equals(null)
  return node!
}

/** The web form's own submit, as a password manager makes it. */
const submitForm = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector('form')!
      .dispatchEvent(
        new window.Event('submit', { bubbles: true, cancelable: true })
      )
  })
  await settle(0)
}

/** Enter pressed in a field, as a person at a keyboard submits. */
const pressEnter = async (label: string): Promise<void> => {
  await act(async () => {
    input(label).dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true
      })
    )
  })
  await settle(0)
}

/** A client whose sign-in calls are recorded and never reach a server. */
function client(): {
  client: TeamStationClient
  codesSent: string[]
  passwordSignIns: string[]
} {
  const codesSent: string[] = []
  const passwordSignIns: string[] = []
  const value = new TeamStationClient({ baseUrl: '/api/v1' })
  value.requestEmailCode = async email => {
    codesSent.push(email)
    return { requestId: 'synthetic-request', clientSecret: 'synthetic-secret' }
  }
  // The code screen polls for a sign-in approved elsewhere; none is.
  value.claimSignIn = async () => undefined
  value.signInWithPassword = async email => {
    passwordSignIns.push(email)
    return { user: { id: 'synthetic-user' } } as unknown as Awaited<
      ReturnType<TeamStationClient['signInWithPassword']>
    >
  }
  return { client: value, codesSent, passwordSignIns }
}

afterEach(async () => {
  await unmount()
})

describe('Sign-in screen', () => {
  it('tags the address as the username and the password as the current password', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    const email = input('E-mail address')
    expect(email.getAttribute('autocomplete')).equals('username')
    expect(email.getAttribute('type')).equals('email')
    await press('Use a password instead')
    expect(input('Password').getAttribute('autocomplete')).equals(
      'current-password'
    )
    // The address keeps its tag across the swap.
    expect(input('E-mail address').getAttribute('autocomplete')).equals(
      'username'
    )
  })

  it('keeps the sign-in code field’s one-time-code translation', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await fill('E-mail address', 'synthetic@example.com')
    await press('Send me a sign-in code')
    await settle(0)
    // TextField's existing mapping, which predates this branch, gives every
    // platform but iOS `sms-otp`, the web included. This pins it unchanged.
    expect(input('Sign-in code').getAttribute('autocomplete')).equals('sms-otp')
  })

  it('sends the code when Enter is pressed in the address field', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await fill('E-mail address', ' synthetic@example.com ')
    await act(async () => {
      input('E-mail address').dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true
        })
      )
    })
    await settle(0)
    expect(f.codesSent).deep.equals(['synthetic@example.com'])
    expect(
      document.querySelector('input[aria-label="Sign-in code"]')
    ).not.equals(null)
  })

  it('sends no code when a password manager submits the address alone', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await fill('E-mail address', 'synthetic@example.com')
    await submitForm()
    expect(f.codesSent).deep.equals([])
    expect(document.querySelector('input[aria-label="Sign-in code"]')).equals(
      null
    )
    // Enter still asks for the code.
    await pressEnter('E-mail address')
    expect(f.codesSent).deep.equals(['synthetic@example.com'])
    input('Sign-in code')
  })

  it('holds the address and the password in one form on the web', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await press('Use a password instead')
    const form = document.querySelector('form')
    expect(form, 'form').not.equals(null)
    expect(form!.contains(input('E-mail address'))).equals(true)
    expect(form!.contains(input('Password'))).equals(true)
    expect(form!.noValidate).equals(true)
    // A native submit() of a dialog-method form outside a dialog loads nothing.
    expect(form!.getAttribute('method')).equals('dialog')
  })

  it('signs in once on a form submit, and cancels the page load', async () => {
    const f = client()
    const signedIn: unknown[] = []
    await mount(
      <LoginScreen
        client={f.client}
        onSignedIn={session => signedIn.push(session)}
      />
    )
    await press('Use a password instead')
    await fill('E-mail address', ' synthetic@example.com ')
    await fill('Password', 'synthetic-password')
    const submit = new window.Event('submit', {
      bubbles: true,
      cancelable: true
    })
    await act(async () => {
      document.querySelector('form')!.dispatchEvent(submit)
    })
    await settle(0)
    expect(submit.defaultPrevented, 'page load cancelled').equals(true)
    expect(f.passwordSignIns).deep.equals(['synthetic@example.com'])
    expect(signedIn).has.length(1)
  })

  it('runs a programmatic form.submit() through the sign-in, without a page load', async () => {
    const f = client()
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await press('Use a password instead')
    await fill('E-mail address', 'synthetic@example.com')
    await fill('Password', 'synthetic-password')
    const form = document.querySelector('form')!
    let prevented: boolean | undefined
    form.addEventListener('submit', event => {
      // After React's handler, which bubbles from the root.
      setTimeout(() => {
        prevented = event.defaultPrevented
      })
    })
    await act(async () => {
      form.submit()
    })
    await settle(0)
    expect(f.passwordSignIns).deep.equals(['synthetic@example.com'])
    expect(prevented, 'page load cancelled').equals(true)
    expect(input('Password').value).equals('synthetic-password')
  })

  it('applies the button’s guards to a form submit and to Enter', async () => {
    const f = client()
    let finish: (() => void) | undefined
    f.client.signInWithPassword = async email => {
      f.passwordSignIns.push(email)
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return { user: { id: 'synthetic-user' } } as unknown as Awaited<
        ReturnType<TeamStationClient['signInWithPassword']>
      >
    }
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await press('Use a password instead')
    await fill('E-mail address', 'synthetic@example.com')
    // No password: nothing is signed in.
    await submitForm()
    await pressEnter('Password')
    expect(f.passwordSignIns).deep.equals([])
    await fill('Password', 'synthetic-password')
    await submitForm()
    // A second submit while the first is in flight starts nothing.
    await submitForm()
    await pressEnter('Password')
    expect(f.passwordSignIns).deep.equals(['synthetic@example.com'])
    await act(async () => {
      finish?.()
    })
    await settle(0)
  })

  it('does not submit a short sign-in code from the form or by Enter', async () => {
    const f = client()
    const codeSignIns: string[] = []
    f.client.signInWithCode = async (_email, code) => {
      codeSignIns.push(code)
      return { user: { id: 'synthetic-user' } } as unknown as Awaited<
        ReturnType<TeamStationClient['signInWithCode']>
      >
    }
    await mount(<LoginScreen client={f.client} onSignedIn={() => undefined} />)
    await fill('E-mail address', 'synthetic@example.com')
    await press('Send me a sign-in code')
    await settle(0)
    await submitForm()
    expect(codeSignIns).deep.equals([])
    expect(f.codesSent).deep.equals(['synthetic@example.com'])
    await fill('Sign-in code', '123')
    await submitForm()
    await pressEnter('Sign-in code')
    expect(codeSignIns).deep.equals([])
    await fill('Sign-in code', '123456')
    // With the address cleared, neither the button nor Enter signs in.
    await fill('E-mail address', '')
    await press('Sign in')
    await pressEnter('Sign-in code')
    expect(codeSignIns).deep.equals([])
    await fill('E-mail address', 'synthetic@example.com')
    await pressEnter('Sign-in code')
    expect(codeSignIns).deep.equals(['123456'])
  })
})
