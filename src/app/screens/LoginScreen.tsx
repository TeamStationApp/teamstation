import React, { useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'

import type { Session, SignInWait, TeamStationClient } from '../../common/api'
import { Button, Card, Screen, TextField } from '../components'
import { analyticsError, useAnalytics } from '../observability/AnalyticsContext'
import { signInRequest } from '../platform/signInRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  LOGIN_EMAIL_ID,
  LOGIN_PASSWORD_ID,
  loginFieldTestId
} from './loginFieldIds'

export interface LoginScreenProps {
  client: TeamStationClient
  onSignedIn: (session: Session) => void
  onDiscover?: () => void
  next?: string
}

/** Which of the two ways in the form is currently offering. */
type Method = 'code' | 'password'

/**
 * Sign in.
 *
 * E-mail first, on Paul's instruction and against the drawn design, which put
 * the password field up front with "E-mail me a code instead" underneath. Of
 * the sixty people imported from PeerTube, thirty-four have no password at all
 * — for most of this audience the code *is* the way in, and a password field
 * they cannot fill is an obstacle placed before the thing that works.
 *
 * So: one address field, a large "Send me a sign-in code", and a quieter "Use
 * a password instead" that swaps a password field into the same space and
 * turns the button into "Sign in". Nothing is hidden behind a second screen,
 * and the address typed carries across the swap.
 *
 * The same words come back for an unknown address as for a known one, so the
 * form cannot be used to find out who has an account. The server behaves the
 * same way, including how it counts attempts against a limit.
 */
export function LoginScreen(props: LoginScreenProps): React.ReactElement {
  const { client, onSignedIn } = props
  const analytics = useAnalytics()
  const theme = useTheme()
  const styles = getStyles(theme)

  const [method, setMethod] = useState<Method>('code')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  /**
   * The sign-in this screen is waiting on.
   *
   * Kept so that tapping the button in the e-mail on another machine finishes
   * the sign-in here: this client polls with a secret only it holds, and the
   * moment the link is spent anywhere it gets its own session.
   */
  const waiting = useRef<SignInWait | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const analyticsMethod = method === 'password' ? 'password' : 'email_code'
  const analyticsStep =
    method === 'password' ? 'password' : codeSent ? 'code' : 'email'
  useEffect(() => {
    analytics
      ?.emit('signup_step_viewed', { mt: analyticsMethod, sp: analyticsStep })
      .catch(() => {})
  }, [analytics, analyticsMethod, analyticsStep])

  const signedIn = (session: Session): void => {
    analytics?.identify(session.user.id, client.token)
    analytics?.emit('login_succeeded', { mt: analyticsMethod }).catch(() => {})
    onSignedIn(session)
  }

  const run = (work: () => Promise<void>): void => {
    analytics?.emit('login_started', { mt: analyticsMethod }).catch(() => {})
    setError(undefined)
    setBusy(true)
    work()
      .catch((caught: unknown) => {
        analytics
          ?.emit('login_failed', {
            mt: analyticsMethod,
            ec: analyticsError(caught)
          })
          .catch(() => {})
        analytics
          ?.emit('signup_step_failed', {
            mt: analyticsMethod,
            sp: analyticsStep,
            ec: analyticsError(caught)
          })
          .catch(() => {})
        setError(
          caught instanceof Error ? caught.message : 'Something went wrong'
        )
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const sendCode = (): void => {
    analytics?.emit('signup_started', { mt: 'email_code' }).catch(() => {})
    run(async () => {
      const wait = await client.requestEmailCode(email.trim(), {
        ...signInRequest,
        next: props.next
      })
      waiting.current = wait
      analytics
        ?.emit('signup_step_completed', { mt: 'email_code', sp: 'email' })
        .catch(() => {})
      setCodeSent(true)
    })
  }

  // While the code screen is up, ask every few seconds whether the sign-in has
  // been approved somewhere else — which is what a tap on the e-mail's button
  // from a laptop, or from the phone app, amounts to.
  useEffect(() => {
    if (!codeSent) return
    let live = true
    const timer = setInterval(() => {
      const wait = waiting.current
      if (wait == null) return
      client
        .claimSignIn(wait)
        .then(session => {
          if (live && session != null) {
            analytics?.identify(session.user.id, client.token)
            analytics?.emit('login_succeeded', { mt: 'link' }).catch(() => {})
            onSignedIn(session)
          }
        })
        .catch(() => undefined)
    }, 3000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [client, codeSent, onSignedIn, analytics])

  const signInWithCode = (): void => {
    run(async () => {
      const session = await client.signInWithCode(email.trim(), code.trim())
      signedIn(session)
      analytics
        ?.emit('signup_step_completed', { mt: 'email_code', sp: 'code' })
        .catch(() => {})
    })
  }

  const signInWithPassword = (): void => {
    run(async () => {
      signedIn(await client.signInWithPassword(email.trim(), password))
    })
  }

  const canSend = email.trim().length > 3

  /**
   * What Enter in the address field does, and what the web form's submit
   * does. It holds to what the visible button allows, so a password manager's
   * submit neither starts a second sign-in nor sends an empty code.
   */
  const submit = (): void => {
    if (busy || !canSend) return
    if (method === 'password') {
      if (password !== '') signInWithPassword()
    } else if (codeSent) {
      if (code.trim().length >= 4) signInWithCode()
    } else sendCode()
  }

  return (
    <Screen centreContent contentStyle={styles.centre}>
      <Card style={styles.card}>
        <View style={styles.heading}>
          <Text style={styles.title}>Sign in to TeamStation</Text>
          <Text style={styles.subtitle}>
            Watch live games, multi-angle replays and follow your teams
          </Text>
        </View>

        <SignInForm onSubmit={submit}>
          <TextField
            label="E-mail address"
            testID={loginFieldTestId(LOGIN_EMAIL_ID, Platform.OS)}
            value={email}
            onChangeText={setEmail}
            placeholder="parent@example.com"
            keyboardType="email-address"
            // The address is the account's sign-in name, so password managers
            // (iCloud Keychain, Autofill with Google, a browser's) must see it
            // as the username: tagged `email`, they neither offer a saved
            // TeamStation password here nor save one against it.
            autoComplete="username"
            // Only where focus is free. In a browser it puts the caret in the
            // field and costs nothing; on a phone it throws up a keyboard that
            // covers the lower half of the card — including `Use a password
            // instead`, which is the one control somebody signing in with a
            // password has to reach before they can type anything at all.
            //
            // The sign-in code field below keeps its `autoFocus` on every
            // platform: by then the keyboard is what you want, because asking
            // for the code is saying you are about to type it.
            autoFocus={Platform.OS === 'web'}
            // Enter submits, which is what a keyboard's "go" key is for and what
            // anybody who has typed an address into a form expects. Noticed
            // because a browser test pressed it and nothing happened.
            onSubmitEditing={submit}
          />

          {method === 'password' && (
            <TextField
              label="Password"
              testID={loginFieldTestId(LOGIN_PASSWORD_ID, Platform.OS)}
              value={password}
              onChangeText={setPassword}
              secure
              autoComplete="current-password"
              onSubmitEditing={signInWithPassword}
            />
          )}

          {method === 'code' && codeSent && (
            <TextField
              label="Sign-in code"
              value={code}
              onChangeText={setCode}
              placeholder="123456"
              keyboardType="number-pad"
              autoComplete="one-time-code"
              autoFocus
              onSubmitEditing={signInWithCode}
            />
          )}

          {error != null && <Text style={styles.error}>{error}</Text>}

          {method === 'password' ? (
            <Button
              label="Sign in"
              block
              busy={busy}
              disabled={!canSend || password === ''}
              onPress={signInWithPassword}
            />
          ) : codeSent ? (
            <Button
              label="Sign in"
              block
              busy={busy}
              disabled={code.trim().length < 4}
              onPress={signInWithCode}
            />
          ) : (
            <Button
              label="Send me a sign-in code"
              block
              busy={busy}
              disabled={!canSend}
              onPress={sendCode}
            />
          )}
        </SignInForm>

        {method === 'code' && codeSent && (
          <Text style={styles.sent}>
            A six-digit code is on its way. Verifying your email creates an
            account when needed. It lasts ten minutes.
          </Text>
        )}

        <Button
          kind="text"
          label={
            method === 'code' ? 'Use a password instead' : 'Use a sign-in code'
          }
          onPress={() => {
            setError(undefined)
            setCodeSent(false)
            setCode('')
            setPassword('')
            setMethod(method === 'code' ? 'password' : 'code')
          }}
        />
        {props.onDiscover != null && (
          <Button
            label="Discover leagues, seasons and teams"
            kind="text"
            onPress={props.onDiscover}
          />
        )}
      </Card>
    </Screen>
  )
}

/**
 * On the web, the sign-in fields sit in a real `<form>`.
 *
 * Safari pairs a password with its username by the form both fields belong
 * to: with only `div`s around them, its Save Password sheet after a sign-in
 * came up with an empty User Name, so the saved password was offered to
 * nobody. The form only groups the fields: `display: contents` keeps it out
 * of the card's layout, `noValidate` keeps the browser's own e-mail check
 * out of the way, and a submit — a password manager filling and submitting
 * it — runs the screen's own sign-in instead of loading a page. Enter in a
 * field never reaches it: the fields' `onSubmitEditing` handles Enter and
 * react-native-web cancels the key's default.
 *
 * `HTMLFormElement.submit()` fires no submit event, so a filler that calls it
 * would load the page again and lose what was typed. `method="dialog"` makes
 * that submit do nothing, as a form outside a dialog has nothing to close,
 * even for an extension calling it from its own isolated script world. A
 * caller in the page's world reaches this form's own `submit()`, which asks
 * for a submit the ordinary way, so `onSubmit` signs in. (An
 * `action="javascript:void 0"` would not do: the CSP's `script-src` blocks
 * `javascript:` URLs, src/buildCsp.mjs.)
 *
 * A phone has no forms, and gets the fields exactly as before.
 */
function SignInForm(props: {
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
export function routeSubmitThroughEvent(form: HTMLFormElement | null): void {
  if (form == null) return
  form.submit = () => {
    form.requestSubmit()
  }
}

const getStyles = cacheStyles((theme: Theme) => ({
  centre: {
    // No `flex: 1`: that made the column exactly as tall as the scroll view,
    // so there was never anything to scroll and the keyboard could cover the
    // card with no way back. `Screen`'s `centreContent` does the centring.
    maxWidth: theme.rem(28)
  },
  card: {
    gap: theme.rem(theme.spaceLgRem)
  },
  heading: {
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.75),
    fontWeight: '700',
    letterSpacing: theme.rem(-0.02),
    textAlign: 'center',
    color: theme.primaryTextColor
  },
  subtitle: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    textAlign: 'center',
    color: theme.secondaryTextColor
  },
  sent: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    textAlign: 'center',
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
