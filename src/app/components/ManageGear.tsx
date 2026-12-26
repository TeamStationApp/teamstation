import React, { useEffect, useState } from 'react'
import { View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { Reveal } from './Reveal'
import { GEAR_REM, SettingsGear } from './SettingsGear'

export interface ManageGearProps {
  client: TeamStationClient
  scopeType: 'league' | 'division' | 'team'
  scopeId: string
  onPress: () => void
  accessibilityLabel?: string
  /**
   * Keeps the gear's room until the read answers, and fades it in there, so
   * that nothing beside it moves. Without it the gear takes its place at once.
   */
  room?: boolean
}

/** Settings access is decided by the server's scope invitation permission. */
export function ManageGear(props: ManageGearProps): React.ReactElement {
  const { client, scopeType, scopeId, onPress, room = false } = props
  const theme = useTheme()
  const [permission, setPermission] = useState<{
    client: TeamStationClient
    scopeType: ManageGearProps['scopeType']
    scopeId: string
    may: boolean
  }>()

  useEffect(() => {
    let live = true
    client
      .invites(scopeType, scopeId)
      .then(answer => {
        if (live)
          setPermission({ client, scopeType, scopeId, may: answer.canInvite })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, scopeId, scopeType])

  const may =
    permission?.client === client &&
    permission.scopeId === scopeId &&
    permission.scopeType === scopeType &&
    permission.may
  const gear = (
    <SettingsGear
      onPress={onPress}
      label={props.accessibilityLabel ?? lstrings.manage_open}
    />
  )
  if (room)
    return (
      <View style={{ width: theme.rem(GEAR_REM), height: theme.rem(GEAR_REM) }}>
        <Reveal still leavesAtOnce shown={may}>
          {gear}
        </Reveal>
      </View>
    )
  return may ? gear : <View />
}
