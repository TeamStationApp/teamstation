import React, { useEffect, useState } from 'react'
import { Switch, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { UmpireSettings } from '../../common/umpires'
import { ListCard, ListRow, SectionHeader } from '../components'
import { Reveal } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { UmpireError, useUmpireWork } from './shared'

/** Between the card and the lines around it. */
const CARD_GAP_REM = 0.75

export type UmpireSettingsDestination =
  | 'leagueUmpires'
  | 'umpireTypes'
  | 'umpireNoteTypes'
  | 'umpireLevels'
  | 'umpireRequirements'
  | 'umpireSchedule'
  | 'umpireNotifications'
export function UmpireSettingsCard({
  client,
  league,
  onOpen,
  onChanged,
  onMoves
}: {
  client: TeamStationClient
  league: string
  onOpen: (screen: UmpireSettingsDestination) => void
  onChanged?: () => void
  /** Its error line comes or goes, in the same update: what is below moves. */
  onMoves?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const [hasLevels, setHasLevels] = useState(false)
  const [settings, setSettings] = useState<UmpireSettings>()
  const { error, busy, run, live } = useUmpireWork(league, onMoves)
  // Levels and types, added on the screens pushed over this one, enable the
  // division requirements below.
  const reveals = useSceneReveals()
  useEffect(() => {
    run(async () => {
      const [value, levels, types] = await Promise.all([
        client.umpireSettings(league),
        client.umpireLevels(league),
        client.umpireTypes(league)
      ])
      if (live()) {
        setSettings(value)
        setHasLevels(levels.length > 0 && types.length > 0)
      }
    })
  }, [client, league, live, run, reveals])
  const update = (value: Partial<UmpireSettings>): void => {
    run(async () => {
      const next = await client.setUmpireSettings(league, value)
      if (live()) {
        setSettings(next)
        onChanged?.()
      }
    })
  }
  const disabled = busy || settings?.management !== true
  return (
    <View style={{ gap: theme.rem(CARD_GAP_REM) }}>
      <SectionHeader title="Umpire Management" />
      <ListCard>
        <ListRow
          title="Enable umpire management"
          toggle
          checked={settings?.management ?? false}
          disabled={busy || settings == null}
          onPress={() => {
            update({ management: settings?.management !== true })
          }}
          end={
            <Switch
              value={settings?.management ?? false}
              disabled={busy || settings == null}
            />
          }
        />
        <ListRow
          title="Manage Umpire Types"
          fadeMuted
          muted={disabled}
          disabled={disabled}
          onPress={() => {
            onOpen('umpireTypes')
          }}
        />
        <ListRow
          title="Manage Umpire Levels"
          fadeMuted
          muted={disabled}
          disabled={disabled}
          onPress={() => {
            onOpen('umpireLevels')
          }}
        />
        <ListRow
          title="Set Division Requirements"
          fadeMuted
          muted={disabled || !hasLevels}
          disabled={disabled || !hasLevels}
          onPress={() => {
            onOpen('umpireRequirements')
          }}
        />
        <ListRow
          title="Manage Umpires"
          fadeMuted
          muted={disabled}
          disabled={disabled}
          onPress={() => {
            onOpen('leagueUmpires')
          }}
        />
        <ListRow
          title="Umpire schedule"
          fadeMuted
          muted={disabled}
          disabled={disabled}
          onPress={() => {
            onOpen('umpireSchedule')
          }}
        />
        <ListRow
          title="Manage Umpire Game Notes"
          fadeMuted
          muted={disabled}
          disabled={disabled}
          onPress={() => {
            onOpen('umpireNoteTypes')
          }}
        />
        <ListRow
          title="Enable Team Credits"
          subtitle="Allow umpires to credit teams that they are a member of."
          subtitleNumberOfLines={0}
          fadeMuted
          muted={disabled}
          disabled={disabled}
          toggle
          checked={settings?.credits ?? false}
          onPress={() => {
            update({ credits: settings?.credits !== true })
          }}
          end={
            <Switch value={settings?.credits ?? false} disabled={disabled} />
          }
        />
        {/* Each admin's own, so open before the league manages umpires. */}
        <ListRow
          title={lstrings.umpire_send_me_notifications}
          subtitle={lstrings.umpire_send_me_notifications_detail}
          subtitleNumberOfLines={0}
          testID="umpire-send-me-notifications"
          onPress={() => {
            onOpen('umpireNotifications')
          }}
        />
      </ListCard>
      <Reveal shown={error !== ''} gapBefore={theme.rem(CARD_GAP_REM)}>
        <UmpireError error={error} />
      </Reveal>
    </View>
  )
}
