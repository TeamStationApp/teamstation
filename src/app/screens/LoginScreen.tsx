import React, { useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'

import type { Session, SignInWait, TeamStationClient } from '../../common/api'
import { useAppleAge } from '../chat/DeclaredAgeGate'
import { Button, Card, Screen, TextField } from '../components'
import { EasedHolds } from '../components/EasedHolds'
import { Expanding } from '../components/Expanding'
import { GoogleMark } from '../components/GoogleMark'
import { InPlaceFade } from '../components/InPlaceFade'
import { OrLine } from '../components/OrLine'
import { useGoogleHealth } from '../hooks/useGoogleHealth'
import { lstrings } from '../locales/strings'
import { analyticsError, useAnalytics } from '../observability/AnalyticsContext'
import { googleSignIn } from '../platform/googleSignIn'
import type { GoogleSignIn } from '../platform/googleSignInType'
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
  /** Google's answer, where it comes back to the app rather than to a page. */
  onGoogleReturn?: (request: string, code: string) => void
  next?: string
  /** This platform's way of asking Google; a test hands in its own. */
  google?: GoogleSignIn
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
 *
 * Continue with Google stands under the main button once the server has said
 * it offers it here. That answer can come after the form is drawn, so it grows
 * in, as the fields and lines do, and what is below moves with it.
 */
export function LoginScreen(props: LoginScreenProps): React.ReactElement {
  const { client, onSignedIn, onGoogleReturn, google = googleSignIn } = props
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
  /** Which button waits; the other is held meanwhile. */
  const [busy, setBusy] = useState<'form' | 'google' | undefined>(undefined)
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
    setBusy('form')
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
        setBusy(undefined)
      })
  }

  const googleHealth = useGoogleHealth(client)
  const appleAge = useAppleAge()
  const signInWithGoogle = (): void => {
    analytics?.emit('login_started', { mt: 'google' }).catch(() => {})
    setError(undefined)
    setBusy('google')
    google
      .start(client, googleHealth, props.next)
      .then(outcome => {
        // Still waiting: the page itself is on its way out.
        if (outcome.status === 'left') return
        setBusy(undefined)
        if (outcome.status === 'returned')
          onGoogleReturn?.(outcome.request, outcome.code)
        if (outcome.status !== 'failed') return
        const { error: caught } = outcome
        analytics
          ?.emit('login_failed', { mt: 'google', ec: analyticsError(caught) })
          .catch(() => {})
        setError(
          caught instanceof Error ? caught.message : lstrings.google_failed
        )
      })
      .catch(() => undefined)
  }
  // Somebody who comes back from Google by hand can ask again.
  useEffect(() => {
    if (busy !== 'google') return
    return google.whenLeft(() => {
      setBusy(undefined)
    })
  }, [busy, google])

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
  const gap = theme.rem(theme.spaceLgRem)
  const entersCode = method === 'code' && codeSent
  // What each button is called now, while its old words are still fading.
  const mainLabel =
    method === 'password' || codeSent ? 'Sign in' : 'Send me a sign-in code'
  const otherLabel =
    method === 'code' ? 'Use a password instead' : 'Use a sign-in code'
  const [ready, handleMain] =
    method === 'password'
      ? [canSend && password !== '', signInWithPassword]
      : codeSent
        ? [code.trim().length >= 4, signInWithCode]
        : [canSend, sendCode]

  return (
    <Screen centreContent contentStyle={styles.centre}>
      <EasedHolds>
        <Card style={styles.card}>
          <View style={styles.heading}>
            <Text style={styles.title}>Sign in to TeamStation</Text>
            <Text style={styles.subtitle}>
              Watch live games, multi-angle replays and follow your teams
            </Text>
          </View>

          <TextField
            label="E-mail address"
            testID={loginFieldTestId(LOGIN_EMAIL_ID, Platform.OS)}
            value={email}
            onChangeText={setEmail}
            placeholder="parent@example.com"
            keyboardType="email-address"
            autoComplete="email"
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
            onSubmitEditing={() => {
              if (!canSend) return
              if (method === 'password') signInWithPassword()
              else if (codeSent) signInWithCode()
              else sendCode()
            }}
          />

          <Expanding
            open={method === 'password'}
            gap={gap}
            testID="sign-in-password"
          >
            <TextField
              label="Password"
              testID={loginFieldTestId(LOGIN_PASSWORD_ID, Platform.OS)}
              value={password}
              onChangeText={setPassword}
              secure
              autoComplete="current-password"
              onSubmitEditing={signInWithPassword}
            />
          </Expanding>

          <Expanding open={entersCode} gap={gap} testID="sign-in-code">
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
          </Expanding>

          <Expanding open={error != null} gap={gap} testID="sign-in-error">
            <Text style={styles.error}>{error}</Text>
          </Expanding>

          <InPlaceFade id={busy === 'form' ? 'busy' : 'ready'}>
            <Button
              label={mainLabel}
              accessibilityLabel={mainLabel}
              fadeLabel="center"
              block
              busy={busy === 'form'}
              disabled={!ready || busy === 'google'}
              onPress={handleMain}
            />
          </InPlaceFade>

          <Expanding open={entersCode} gap={gap} testID="sign-in-sent">
            <Text style={styles.sent}>
              A six-digit code is on its way. Verifying your email creates an
              account when needed. It lasts ten minutes.
            </Text>
          </Expanding>

          <Expanding
            open={google.offered(googleHealth)}
            gap={gap}
            testID="sign-in-google"
          >
            <View style={styles.google}>
              <OrLine />
              <InPlaceFade id={busy === 'google' ? 'busy' : 'ready'}>
                <Button
                  label={lstrings.google_continue}
                  kind="secondary"
                  block
                  leading={<GoogleMark />}
                  busy={busy === 'google'}
                  // Until Apple has said how old this device's person is,
                  // the server could not be told.
                  disabled={appleAge === 'pending' || busy === 'form'}
                  onPress={signInWithGoogle}
                />
              </InPlaceFade>
            </View>
          </Expanding>

          <Button
            kind="text"
            label={otherLabel}
            accessibilityLabel={otherLabel}
            fadeLabel="center"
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
              label="Discover leagues, divisions and teams"
              kind="text"
              onPress={props.onDiscover}
            />
          )}
        </Card>
      </EasedHolds>
    </Screen>
  )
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
  google: {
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
