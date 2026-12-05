import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DraftSummary } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow, Screen } from '../components'
import { useSceneShown } from '../components/sceneShown'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

export interface LeagueDraftProps {
  client: TeamStationClient
  leagueId: string
  recordId?: string
  onOpen: (id: string) => void
  onBack: () => void
}
export function LeagueDraftScreen({
  client,
  leagueId,
  recordId,
  onOpen,
  onBack
}: LeagueDraftProps): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const shown = useSceneShown()
  const [items, setItems] = useState<DraftSummary[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    if (shown)
      client.assessments
        .drafts(leagueId)
        .then(page => {
          if (live) setItems(page.drafts)
        })
        .catch((e: unknown) => {
          if (live)
            setError(e instanceof Error ? e.message : 'Unable to load drafts.')
        })
    return () => {
      live = false
    }
  }, [client, leagueId, shown])
  return (
    <Screen contentStyle={{ gap: theme.rem(0.7) }}>
      <View style={s.row}>
        <Button compact kind="text" label="Back" onPress={onBack} />
        <UmpireHeading>
          {items.find(d => d.id === recordId)?.name ?? 'Draft'}
        </UmpireHeading>
      </View>
      {error !== '' && <Text style={s.error}>{error}</Text>}
      <ListCard>
        {items.map(d => (
          <ListRow
            key={d.id}
            title={d.name}
            badgeLabel={d.state}
            onPress={() => {
              onOpen(d.id)
            }}
          />
        ))}
      </ListCard>
      {items.length === 0 && error === '' && (
        <Text style={s.hint}>No drafts yet.</Text>
      )}
    </Screen>
  )
}
