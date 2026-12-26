import React, { useEffect, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { Button } from './Button'

/** What `useFollowing` answers, for the `FollowButton` that draws it. */
export interface Follow {
  /** Whether this person is offered Follow at all. */
  shown: boolean
  /** Whether they follow the group: undefined until the server has answered. */
  following?: boolean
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
  const [busy, setBusy] = useState(false)
  useEffect(() => {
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
      () => undefined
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
    )
      .then(
        () => {
          // Only the answer that was pressed: another group's may have come.
          setAnswer(was =>
            was === answer && was != null
              ? { ...was, following: !was.following }
              : was
          )
        },
        () => undefined
      )
      .finally(() => {
        setBusy(false)
      })
  }
  return { shown, following, busy, press, name }
}

/** Follow, or Following to stop; nothing until the answer is known. */
export function FollowButton({
  follow
}: {
  follow: Follow
}): React.ReactElement | null {
  const { shown, following, busy, press, name } = follow
  if (!shown || following == null) return null
  return (
    <Button
      label={following ? 'Following' : 'Follow'}
      accessibilityLabel={`${following ? 'Unfollow' : 'Follow'} ${name}`}
      compact
      kind={following ? 'secondary' : 'primary'}
      busy={busy}
      onPress={press}
    />
  )
}
