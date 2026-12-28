import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import type {
  GoogleConfirmAccount,
  GoogleFinish,
  GoogleReturn,
  Session,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { useAppleAge } from '../chat/DeclaredAgeGate'
import { Button, Card, CardContent, ListRow, Screen } from '../components'
import { CancelAction } from '../components/CancelAction'
import { EasedHolds } from '../components/EasedHolds'
import { Expanding } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { StateCrossFade } from '../components/StateCrossFade'
import { lstrings } from '../locales/strings'
import { analyticsError, useAnalytics } from '../observability/AnalyticsContext'
import { googleSignIn } from '../platform/googleSignIn'
import type { GoogleSignIn } from '../platform/googleSignInType'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface GoogleSignInScreenProps {
  client: TeamStationClient
  /** What the return address carried: the attempt and its one-time code. */
  request?: string
  code?: string
  /** Or why it carries none, in the server's one word. */
  error?: string
  onSignedIn: (session: Session) => void
  /** The ordinary form, for the page the sign-in was for. */
  onSignInAgain: (next: string | undefined) => void
  /** This platform's way of asking Google; a test hands in its own. */
  google?: GoogleSignIn
}

/** What the card shows. */
type Shown =
  | { kind: 'working' }
  | { kind: 'confirm'; account: GoogleConfirmAccount }
  /** Asking again cannot help. */
  | { kind: 'refused'; message: string }
  /** It may: nothing says the attempt is spent. */
  | { kind: 'failed'; message: string }

const WORKING: Shown = { kind: 'working' }

const expired = (): Shown => ({
  kind: 'refused',
  message: lstrings.google_expired
})

/**
 * What the address alone says: nothing yet with a code to finish with, nor
 * when it was cancelled, which goes straight on to the form.
 */
function opening({
  request,
  code,
  error
}: Pick<GoogleSignInScreenProps, 'request' | 'code' | 'error'>): Shown {
  if (error === 'cancelled') return WORKING
  if (error === 'unverified')
    return { kind: 'refused', message: lstrings.google_unverified }
  if (error === 'failed')
    return { kind: 'refused', message: lstrings.google_failed }
  return request == null || code == null ? expired() : WORKING
}

/** The answers after which the same request would only be refused again. */
const FINAL = new Set([
  'unauthorized',
  'forbidden',
  'badRequest',
  'notFound',
  'rateLimited'
])

function failureOf(error: unknown): Shown {
  return {
    kind:
      error instanceof HttpError && FINAL.has(error.code)
        ? 'refused'
        : 'failed',
    message: error instanceof Error ? error.message : lstrings.google_failed
  }
}

/**
 * Where each return has got to, kept apart from its screen, as
 * `SignInLinkScreen` keeps its links': asked for once at a time however often
 * the screen is drawn, the session handed, once, to the screen showing when it
 * arrives, and a refusal kept, so a redraw says so without asking again.
 */
const attempts = new Map<string, Promise<Shown>>()
const deliverTo = new Map<string, (session: Session) => void>()

async function settle(
  request: string,
  ask: () => Promise<GoogleFinish | undefined>,
  onFailed: (error: unknown) => void
): Promise<Shown> {
  const out = attempts.get(request)
  if (out != null) return await out
  const attempt = ask().then(
    (answer): Shown => {
      if (answer == null) return expired()
      attempts.delete(request)
      if (answer.status === 'confirm')
        return { kind: 'confirm', account: answer.account }
      deliverTo.get(request)?.(answer.session)
      return WORKING
    },
    (error: unknown): Shown => {
      onFailed(error)
      const failure = failureOf(error)
      if (failure.kind === 'failed') attempts.delete(request)
      return failure
    }
  )
  attempts.set(request, attempt)
  return await attempt
}

/**
 * Where Google sends somebody back.
 *
 * It finishes the sign-in with what the address carried and what this tab or
 * app kept when it asked. An address that is already on an account is not
 * linked until the person has seen which account and tapped; nothing else is
 * asked. The form is one tap away throughout, the wait included, as on
 * `SignInLinkScreen`.
 */
export function GoogleSignInScreen(
  props: GoogleSignInScreenProps
): React.ReactElement {
  const {
    client,
    request,
    code,
    error,
    onSignedIn,
    onSignInAgain,
    google = googleSignIn
  } = props
  const analytics = useAnalytics()
  const appleAge = useAppleAge()
  const theme = useTheme()
  const styles = getStyles(theme)
  // One state, so another account comes with the end of the button's wait.
  const [{ shown, linking }, setState] = useState<{
    shown: Shown
    linking: boolean
  }>(() => ({ shown: opening(props), linking: false }))
  const mounted = useRef(false)
  // The newest handlers, read when an answer arrives, so a redraw that hands
  // new ones in never asks the server again.
  const signedIn = useRef(onSignedIn)
  signedIn.current = onSignedIn
  const signInAgain = useRef(onSignInAgain)
  signInAgain.current = onSignInAgain
  const report = useRef(analytics)
  report.current = analytics

  const leave = useCallback((): void => {
    google
      .waiting()
      .then(async attempt => {
        await google.forget()
        if (mounted.current) signInAgain.current(attempt?.next)
      })
      .catch(() => undefined)
  }, [google])

  const under13 = typeof appleAge !== 'string' && appleAge.kind === 'under13'
  const ask = useCallback(
    (send: (returned: GoogleReturn) => Promise<GoogleFinish>): void => {
      if (request == null || code == null) return
      settle(
        request,
        async () => {
          const attempt = await google.waiting()
          if (attempt?.requestId !== request) return undefined
          return await send({
            requestId: request,
            clientSecret: attempt.clientSecret,
            code,
            deviceUnder13: under13 ? true : undefined
          })
        },
        caught => {
          report.current
            ?.emit('login_failed', { mt: 'google', ec: analyticsError(caught) })
            .catch(() => {})
        }
      )
        .then(next => {
          if (mounted.current) setState({ shown: next, linking: false })
        })
        .catch(() => undefined)
    },
    [request, code, google, under13]
  )
  const finish = useCallback((): void => {
    ask(async returned => await client.finishGoogleSignIn(returned))
  }, [ask, client])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (error === 'cancelled') leave()
  }, [error, leave])

  useEffect(() => {
    if (request == null || code == null) return
    const deliver = (session: Session): void => {
      google.forget().catch(() => undefined)
      report.current?.identify(session.user.id, client.token)
      report.current?.emit('login_succeeded', { mt: 'google' }).catch(() => {})
      signedIn.current(session)
    }
    deliverTo.set(request, deliver)
    // Until Apple has said how old this device's person is, the server could
    // not be told: an account made meanwhile could be a child's.
    if (appleAge !== 'pending') finish()
    return () => {
      if (deliverTo.get(request) === deliver) deliverTo.delete(request)
    }
  }, [request, code, google, client, appleAge, finish])

  const otherWay = (
    <Button
      kind={shown.kind === 'refused' ? 'primary' : 'text'}
      label={lstrings.google_other_way}
      onPress={leave}
    />
  )

  return (
    <Screen>
      <EasedHolds>
        <Card flush>
          <Expanding open resize testID="google-sign-in">
            <StateCrossFade
              id={
                shown.kind === 'confirm'
                  ? `confirm:${shown.account.userId}`
                  : shown.kind
              }
            >
              {shown.kind === 'working' ? (
                <CardContent style={styles.body}>
                  <Text style={styles.title}>{lstrings.google_working}</Text>
                  <ActivityIndicator color={theme.primaryTextColor} />
                  {otherWay}
                </CardContent>
              ) : shown.kind === 'confirm' ? (
                <View>
                  <CardContent style={styles.question}>
                    <Text style={[styles.title, styles.asked]}>
                      {lstrings.google_confirm_title}
                    </Text>
                  </CardContent>
                  <ListRow
                    title={shown.account.displayName}
                    subtitle={shown.account.email}
                    subtitleNumberOfLines={2}
                    person={{ userId: shown.account.userId }}
                  />
                  <CardContent style={[styles.body, styles.answers]}>
                    <InPlaceFade id={linking ? 'busy' : 'ready'}>
                      <Button
                        label={lstrings.google_confirm_link}
                        block
                        busy={linking}
                        onPress={() => {
                          const { userId } = shown.account
                          setState({ shown, linking: true })
                          ask(
                            async returned =>
                              await client.linkGoogleSignIn(returned, userId)
                          )
                        }}
                      />
                    </InPlaceFade>
                    <CancelAction disabled={linking} onPress={leave} />
                  </CardContent>
                </View>
              ) : (
                <CardContent style={styles.body}>
                  <Text style={styles.title}>
                    {lstrings.google_failed_title}
                  </Text>
                  <Text style={styles.error}>{shown.message}</Text>
                  {shown.kind === 'failed' && (
                    <Button
                      label={lstrings.common_retry}
                      onPress={() => {
                        setState({ shown: WORKING, linking: false })
                        finish()
                      }}
                    />
                  )}
                  {otherWay}
                </CardContent>
              )}
            </StateCrossFade>
          </Expanding>
        </Card>
      </EasedHolds>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  body: {
    gap: theme.rem(theme.spaceMdRem),
    alignItems: 'stretch'
  },
  // The row between them has its own inset, which is the gap on both sides.
  question: {
    paddingBottom: 0
  },
  answers: {
    paddingTop: 0
  },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.25),
    fontWeight: '700',
    textAlign: 'center'
  },
  // On the row's and the buttons' own left edge.
  asked: {
    textAlign: 'left'
  },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    textAlign: 'center'
  }
}))
