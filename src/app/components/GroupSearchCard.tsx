import React from 'react'
import { ActivityIndicator, View } from 'react-native'

import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { Card } from './Card'
import { CrossFade } from './CrossFade'
import { ListRow } from './ListRow'

/** Home's group row, in its own card for an unbounded search result list. */
export function GroupSearchCard({
  group,
  accessibilityLabel,
  disabled,
  onPress,
  action,
  detail,
  busy
}: {
  group: PublicGroup
  accessibilityLabel: string
  disabled?: boolean
  onPress: () => void
  action?: React.ReactNode
  /** Drawn in place of the card's own detail lines. */
  detail?: string
  /** Set, the chevron cross-fades to a spinner while true, and back. */
  busy?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const details = [
    ...(group.parentNames.length === 0
      ? []
      : [`Parents: ${group.parentNames.join(', ')}`]),
    ...(group.locality == null ? [] : [localityLabel(group.locality)]),
    ...(group.kind === 'season'
      ? [seasonPeriodLabel(group.startsOn, group.endsOn)]
      : []),
    ...(group.external ? ['Placeholder team'] : [])
  ].filter(Boolean)
  return (
    <Card flush style={styles.card} testID="group-search-card">
      <View style={styles.identity}>
        <ListRow
          title={group.name}
          group={{
            kind: group.kind,
            id: group.id,
            leagueId: group.leagueId,
            name: group.name,
            uri: group.imageUrl,
            leagueUri: group.leaguePictureUrl
          }}
          subtitle={
            detail ?? (details.length === 0 ? undefined : details.join('\n'))
          }
          subtitleNumberOfLines={0}
          accessibilityLabel={accessibilityLabel}
          disabled={disabled}
          chevron={busy == null}
          end={
            busy != null && (
              <View style={styles.mark}>
                <CrossFade of={busy ? 'busy' : 'chevron'} style={styles.mark}>
                  {busy ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.secondaryTextColor}
                    />
                  ) : (
                    <ButtonIcon
                      name="chevron_right"
                      color={theme.secondaryTextColor}
                    />
                  )}
                </CrossFade>
              </View>
            )
          }
          onPress={onPress}
        />
      </View>
      {action != null && <View style={styles.action}>{action}</View>}
    </Card>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: { flexDirection: 'row', alignItems: 'center' },
  /** The chevron's box, which the spinner takes too. */
  mark: {
    width: theme.rem(1.5),
    height: theme.rem(1.5),
    alignItems: 'center',
    justifyContent: 'center'
  },
  identity: { flex: 1, minWidth: 0 },
  action: { paddingRight: theme.rem(theme.cardContentInsetRem) }
}))
