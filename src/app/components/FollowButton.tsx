import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { Button } from './Button'
import { InPlaceFade } from './InPlaceFade'

/** What `useFollowing` answers, for the `FollowButton` that draws it. */
export interface Follow {
  /** Whether this person is offered Follow at all. */
  shown: boolean
  /** Whether they follow the group: undefined until the server has answered. */
  following?: boolean
  /** The server has yet to answer that: not so once the request has failed. */
  asking: boolean
  /** A press is waiting for the server. */
  busy: boolean
  press: () => void
  /** The group's name, for what the button is read out as. */
  name: string
}

/**
 * Whether this person follows a league, division or team, and the press that
 * changes it, for somebody who neither runs the group nor belongs to it. It
 * asks for the person's follows itself, and only once `shown`; nobody signed
 * in has no answer.
 *
 * Following changes no access: it only puts the group on the person's Home.
 */
export function useFollowing(
  client: TeamStationClient,
  group: GroupRef,
  name: string,
  shown: boolean
): Follow {
  const { kind, id } = group
  const [answer, setAnswer] = useState<{
    client: TeamStationClient
    kind: GroupRef['kind']
    id: string
    following: boolean
  }>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setFailed(false)
    if (!shown) {
      // Shown again, it is asked of the server again.
      setAnswer(undefined)
      return
    }
    let active = true
    client.follows().then(
      groups => {
        if (active)
          setAnswer({
            client,
            kind,
            id,
            following: groups.some(
              followed => followed.kind === kind && followed.id === id
            )
          })
      },
      () => {
        if (active) setFailed(true)
      }
    )
    return () => {
      active = false
    }
  }, [client, kind, id, shown])
  const following =
    answer?.client === client && answer.kind === kind && answer.id === id
      ? answer.following
      : undefined
  const press = (): void => {
    setBusy(true)
    ;(following === true
      ? client.unfollow({ kind, id })
      : client.follow({ kind, id }).then(() => undefined)
    ).then(
      () => {
        // Only the answer that was pressed: another group's may have come.
        setAnswer(was =>
          was === answer && was != null
            ? { ...was, following: !was.following }
            : was
        )
        setBusy(false)
      },
      () => {
        setBusy(false)
      }
    )
  }
  const asking = shown && following == null && !failed
  return { shown, following, asking, busy, press, name }
}

/**
 * Follow, or Following to stop; nothing until the answer is known. Each pill,
 * the one waiting for the server included, takes the last one's place through
 * a fade, from the right edge they share. The waiting pill keeps the width of
 * the one that was pressed, its spinner where the label was.
 */
export function FollowButton({
  follow,
  style
}: {
  follow: Follow
  /** The look of what is around a pill, which comes and goes with it: its gap. */
  style?: StyleProp<ViewStyle>
}): React.ReactElement {
  const { shown, following, busy, press, name } = follow
  const label =
    !shown || following == null ? '' : following ? 'Following' : 'Follow'
  const state = busy && label !== '' ? `${label}, waiting` : label
  const box = useRef<React.ComponentRef<typeof View>>(null)
  // The pill's own width, as last laid out with its label.
  const width = useRef<number | undefined>(undefined)
  // On the web, the pill that held the keyboard's focus hands it to the one
  // that takes its place: leaving, it is out of the keyboard's reach. A pill
  // that waits is disabled, which no browser focuses: the box around it holds
  // the focus until the next one comes.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    const node = box.current as unknown as HTMLElement | null
    if (node?.contains(document.activeElement) !== true) return
    const next = busy
      ? node
      : node.querySelector<HTMLElement>('[role="button"]')
    next?.focus({ preventScroll: true })
  }, [state, busy])
  return (
    <View ref={box} {...(Platform.OS === 'web' && { tabIndex: -1 })}>
      <InPlaceFade id={state} anchor="topEnd" style={{ alignSelf: 'flex-end' }}>
        {label !== '' && (
          <View style={style}>
            <View
              onLayout={event => {
                if (!busy) width.current = event.nativeEvent.layout.width
              }}
            >
              <Button
                label={label}
                accessibilityLabel={`${following === true ? 'Unfollow' : 'Follow'} ${name}`}
                compact
                kind={following === true ? 'secondary' : 'primary'}
                busy={busy}
                onPress={press}
                style={busy && { width: width.current }}
              />
            </View>
          </View>
        )}
      </InPlaceFade>
    </View>
  )
}
