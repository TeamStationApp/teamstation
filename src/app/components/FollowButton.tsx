import React, { useEffect, useState } from 'react'
import { View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { Reveal } from './Reveal'
import { SteadyButton, useWidestLabel } from './SteadyButton'

/**
 * Follow, or Following to stop, for a league, division or team somebody neither
 * runs nor belongs to. It asks for the person's follows itself, and draws
 * nothing until it knows — or at all when nobody is signed in.
 *
 * Following changes no access: it only puts the group on the person's Home.
 *
 * It is as wide in each of its three looks, so nothing beside it moves.
 */
export function FollowButton(props: {
  client: TeamStationClient
  group: GroupRef
  name: string
  /**
   * Keeps its room until the read answers, and fades it in there. Without it
   * the button takes its place at once.
   */
  room?: boolean
}): React.ReactElement | null {
  const { client, group, name, room = false } = props
  const [following, setFollowing] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    setFollowing(undefined)
    client.follows().then(
      groups => {
        if (active)
          setFollowing(
            groups.some(
              followed =>
                followed.kind === group.kind && followed.id === group.id
            )
          )
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [client, group.kind, group.id])
  const kept = useWidestLabel(room ? LABELS : undefined, { compact: true })
  const button = (
    <SteadyButton
      label={following === true ? 'Following' : 'Follow'}
      labels={LABELS}
      accessibilityLabel={`${following === true ? 'Unfollow' : 'Follow'} ${name}`}
      compact
      kind={following === true ? 'secondary' : 'primary'}
      busy={busy}
      onPress={() => {
        setBusy(true)
        ;(following === true
          ? client.unfollow(group)
          : client.follow(group).then(() => undefined)
        )
          .then(
            () => {
              setFollowing(following !== true)
            },
            () => undefined
          )
          .finally(() => {
            setBusy(false)
          })
      }}
    />
  )
  if (!room) return following == null ? null : button
  return (
    <View
      onLayout={kept.handleLayout}
      style={{ minWidth: kept.width, minHeight: HEIGHT }}
    >
      {kept.copy}
      <Reveal still shown={following != null}>
        {button}
      </Reveal>
    </View>
  )
}

/** Every word it shows. */
const LABELS = ['Follow', 'Following']
/** A compact `Button`'s. */
const HEIGHT = 36
