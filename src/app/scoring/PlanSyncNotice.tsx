import React from 'react'
import { Text, View } from 'react-native'

import { Expanding } from '../components/Expanding'
import { StateCrossFade } from '../components/StateCrossFade'
import { useLastDefined } from '../components/stateMotion'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { FieldMotion } from './FieldMotion'
import {
  NOTICE_CARD_GAP,
  NoticeCardAction,
  NoticeCardActions
} from './NoticeCardActions'
import type { PlanSyncCard } from './planInning'

/**
 * The card dropped from the top of the scoring screen when an inning's plan
 * column could not be downloaded: it names the team, and offers Accept,
 * which keeps the lineup the game has, and Try again, which asks once more.
 * One card at a time, the away side's first.
 */
export function PlanSyncNotice({
  cards,
  onRetry,
  onAccept,
  top = 62
}: {
  cards: readonly PlanSyncCard[]
  onRetry: (card: PlanSyncCard) => void
  onAccept: (card: PlanSyncCard) => void
  /**
   * Where the card starts: below ☰ (`toastTopBelow`), which a phone's status
   * bar moves down; the web's 62 by default.
   */
  top?: number
}): React.ReactElement | null {
  const theme = useTheme()
  const asked =
    cards.find(each => each.side === 'away') ??
    cards.find(each => each.side === 'home')
  const card = useLastDefined(asked)
  if (card == null) return null
  return (
    <FieldMotion
      open={asked != null}
      testID="planSyncNotice"
      // The card takes every touch on it: nothing under it is reached.
      pointerEvents="auto"
      style={{
        position: 'absolute',
        top,
        left: 12,
        right: 12,
        zIndex: 99,
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 2,
        borderColor: theme.scoringInstructionBorder,
        backgroundColor: theme.scoringInstructionBackground,
        padding: 12
      }}
    >
      <Expanding open resize wraps>
        <StateCrossFade id={`${card.side} ${card.teamName}`}>
          <View style={{ gap: NOTICE_CARD_GAP }}>
            <Text
              accessibilityLiveRegion="polite"
              style={{
                fontFamily: theme.semiBoldTextFont,
                color: theme.scoringInstructionText,
                fontSize: 16
              }}
            >
              {sprintf(lstrings.scoring_plan_sync_failed, card.teamName)}
            </Text>
            <NoticeCardActions>
              <NoticeCardAction
                label={lstrings.scoring_plan_sync_accept}
                onPress={() => {
                  onAccept(card)
                }}
              />
              <NoticeCardAction
                filled
                label={lstrings.scoring_plan_sync_retry}
                onPress={() => {
                  onRetry(card)
                }}
              />
            </NoticeCardActions>
          </View>
        </StateCrossFade>
      </Expanding>
    </FieldMotion>
  )
}
