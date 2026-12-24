import React from 'react'
import { Pressable, Text, View } from 'react-native'

import type { RosterCandidate } from '../../common/api'
import { useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { PersonAffiliationLine } from './PersonAffiliationLine'
import { PersonEmblem } from './PersonEmblem'

/**
 * One search result in the app theme, a card of its own: the player's
 * picture or initials, their name, the affiliation line under it
 * (`PersonAffiliationLine`), and a chevron, or with `action="add"` a green
 * Add, for a tap that adds them to a season at once.
 */
export function CandidateCard({
  candidate,
  action = 'choose',
  onPress
}: {
  candidate: RosterCandidate
  action?: 'choose' | 'add'
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        action === 'add'
          ? `Add ${candidate.shortName} to this season`
          : `Choose ${candidate.shortName}`
      }
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 64,
        marginBottom: theme.rem(0.5),
        paddingHorizontal: theme.rem(0.75),
        paddingVertical: theme.rem(0.625),
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.rem(0.75),
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 1,
        borderColor: theme.defaultBorderColor,
        backgroundColor: pressed
          ? theme.containerBackgroundColor
          : theme.cardBackgroundColor,
        shadowColor: '#000000',
        shadowOpacity: 0.06,
        shadowRadius: 6,
        shadowOffset: { width: 0, height: 2 },
        elevation: 1
      })}
    >
      <PersonEmblem
        userId={candidate.userId}
        name={candidate.shortName}
        uri={candidate.avatarUrl}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{
            color: theme.primaryTextColor,
            fontFamily: theme.semiBoldTextFont,
            fontSize: theme.rem(1)
          }}
        >
          {candidate.shortName}
        </Text>
        <PersonAffiliationLine
          affiliations={candidate.affiliations}
          testID="Candidate affiliations"
        />
      </View>
      {action === 'add' ? (
        <Text
          style={{
            color: theme.successColor,
            fontFamily: theme.semiBoldTextFont,
            fontSize: theme.rem(1)
          }}
        >
          Add
        </Text>
      ) : (
        <ButtonIcon name="chevron_right" color={theme.secondaryTextColor} />
      )}
    </Pressable>
  )
}
