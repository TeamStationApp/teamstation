import React, {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Pressable, Text, type View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { TeamStationClient } from '../../common/api'
import { secureUuid } from '../../common/secureRandom'
import { Button } from '../components/Button'
import { ChangingMessage } from '../components/ChangingMessage'
import { ContentShow } from '../components/contentEase'
import {
  HIDE_MOTION,
  SHOW_MOTION,
  useMovedTransition
} from '../components/presenceMotion'
import { RadioMark } from '../components/RadioMark'
import { Reveal } from '../components/Reveal'
import { useHeldHeight } from '../components/useHeldHeight'
import { useMotionPreference } from '../components/useMotionPreference'
import { WarningSheet } from '../components/WarningSheet'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'

const resourceName = {
  stats: 'Individual player stats',
  videos: 'Videos',
  plays: 'Plays'
} as const

/** The page has scrolled by then, and that has been drawn. */
const SCROLLED_MS = 50

/**
 * A request is explicit and names one team; it never grants access itself.
 *
 * What it says changes in place: its words cross-fade as their height eases,
 * and the teams to choose from and the button open and close.
 */
export function MembershipAccess({
  client,
  signedIn,
  teams,
  onSignIn,
  onClose,
  presentation = 'inline',
  visible,
  resource = 'stats'
}: {
  client: TeamStationClient
  signedIn: boolean
  teams: Array<{ id: string; name: string }>
  onSignIn: () => void
  onClose?: () => void
  presentation?: 'inline' | 'sheet'
  /** Whether the sheet is up: closed by it, it slides away still drawn. */
  visible?: boolean
  resource?: 'stats' | 'videos' | 'plays' | 'replay' | 'recap'
}): React.ReactElement {
  const theme = useTheme()
  const [choices, setChoices] = useState<typeof teams>()
  const [selected, setSelected] = useState<string>()
  const [busy, setBusy] = useState(false)
  // Once sent, what it says in answer comes as the rest `moves`, or, on the
  // wall with Reduce Motion, once the wall has faded out as it stood: it then
  // fades in with the wall, and only then.
  const [sent, setSent] = useState<'leaving' | 'faded' | 'moves'>()
  const reduced = useMotionPreference(true)
  const [error, setError] = useState<string>()
  const keys = useRef(new Map<string, string>())
  const action = async (): Promise<void> => {
    if (!signedIn) {
      onClose?.()
      onSignIn()
      return
    }
    if (sent != null) {
      onClose?.()
      return
    }
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      if (choices == null) {
        const groups = await Promise.all(
          teams.map(async team => ({
            team,
            detail: await client.group({ kind: 'team', id: team.id })
          }))
        )
        const available = groups
          .filter(group => !group.detail.group.external)
          .map(group => group.team)
        if (available.length === 0)
          throw new Error('These teams do not accept membership requests yet.')
        setChoices(available)
        if (available.length === 1) setSelected(available[0].id)
        return
      }
      if (selected == null) {
        setError('Choose the team you want to join.')
        return
      }
      let key = keys.current.get(selected)
      if (key == null) {
        key = `membership-${secureUuid()}`
        keys.current.set(selected, key)
      }
      await client.inviteRelationship({
        kind: 'membership',
        teamId: selected,
        idempotencyKey: key
      })
      setSent(reduced && presentation === 'inline' ? 'leaving' : 'moves')
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The request could not be sent. Please try again.'
      )
    } finally {
      setBusy(false)
    }
  }
  const answered = sent != null && sent !== 'leaving'
  const message = answered
    ? 'Membership request sent'
    : resource === 'videos'
      ? lstrings.game_videos_members_only
      : resource === 'replay'
        ? lstrings.game_replay_members_only
        : resource === 'plays'
          ? lstrings.plays_members_only
          : resource === 'recap'
            ? lstrings.recap_members_only
            : teams.length === 1
              ? 'You need to be a member of this team to see individual player stats.'
              : lstrings.box_score_members_only
  const detail =
    error ??
    (answered
      ? resource === 'replay'
        ? lstrings.game_replay_members_after_request
        : resource === 'recap'
          ? lstrings.recap_members_after_request
          : `A team administrator will review your request. ${resourceName[resource]} become available after approval.`
      : !signedIn
        ? 'Log in or create an account first to request membership.'
        : choices != null
          ? 'Choose a team. Its administrators will review your request.'
          : undefined)
  const actionLabel = answered
    ? 'Done'
    : !signedIn
      ? 'Log in / Sign up'
      : choices == null
        ? 'Request membership'
        : 'Send request'
  const onAction = (): void => {
    action().catch(() => undefined)
  }
  const choosing = choices != null && !answered
  // What is below something that came or went, for Reduce Motion.
  const arrangement = `${message}\n${detail ?? ''}\n${choosing}\n${answered}`
  const moved = useMovedTransition(arrangement)
  const { onLayout, style: held } = useHeldHeight(arrangement)
  // The answer is far shorter than the teams it replaces: a page scrolled down
  // them goes back up to it. With Reduce Motion the wall fades out where it
  // is first, and in once the page is there.
  const opacity = useSharedValue(1)
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const show = useContext(ContentShow)
  const wall = useRef<React.ComponentRef<typeof View>>(null)
  const goUp = useCallback(
    (animated: boolean): void => {
      if (wall.current != null) show?.(wall.current, animated)
      if (animated) return
      opacity.value = withDelay(
        SCROLLED_MS,
        withTiming(1, SHOW_MOTION),
        ReduceMotion.Never
      )
    },
    [show, opacity]
  )
  const gone = useCallback((): void => {
    setSent('faded')
  }, [])
  const told = useRef(false)
  useLayoutEffect(() => {
    if (sent == null || told.current) return
    if (sent === 'leaving') {
      opacity.value = withTiming(0, HIDE_MOTION, done => {
        if (done === true) scheduleOnRN(gone)
      })
      return
    }
    told.current = true
    goUp(sent === 'moves')
  }, [sent, goUp, gone, opacity])
  const rows = choices?.map(team => (
    <Pressable
      key={team.id}
      accessibilityRole="radio"
      accessibilityLabel={team.name}
      accessibilityState={{ checked: selected === team.id }}
      // react-native-web draws no `aria-checked` from the state above.
      aria-checked={selected === team.id}
      disabled={busy}
      onPress={() => {
        setSelected(team.id)
        // It answers what was asked for, or changes what failed.
        setError(undefined)
      }}
      style={{
        padding: theme.rem(0.75),
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.rem(0.75),
        borderBottomWidth: 1,
        borderBottomColor:
          presentation === 'sheet' ? '#806100' : theme.secondaryTextColor
      }}
    >
      <Text
        style={{
          flex: 1,
          color: presentation === 'sheet' ? '#211B00' : theme.primaryTextColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: theme.rem(1)
        }}
      >
        {team.name}
      </Text>
      <RadioMark on={selected === team.id} />
    </Pressable>
  ))
  const gap = theme.rem(1)
  if (presentation === 'sheet')
    return (
      <WarningSheet
        visible={visible}
        message={message}
        detail={detail}
        actionLabel={actionLabel}
        onAction={onAction}
        onClose={() => onClose?.()}
        busy={busy}
      >
        <Reveal shown={choosing} layout={moved}>
          {rows}
        </Reveal>
      </WarningSheet>
    )
  return (
    <Animated.View
      ref={wall}
      testID="statsMembershipAccess"
      onLayout={onLayout}
      style={[{ gap, padding: gap }, held, fade]}
    >
      <ChangingMessage
        // Unseen as they change, its words stand there at once.
        key={String(sent === 'faded')}
        message={message}
        detail={detail}
        gap={gap}
        messageStyle={{
          color: theme.primaryTextColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: theme.rem(1.125),
          textAlign: 'center'
        }}
        detailStyle={{
          color: theme.primaryTextColor,
          fontFamily: theme.regularTextFont,
          fontSize: theme.rem(1),
          textAlign: 'center'
        }}
      />
      {/* What the answer takes away has faded with the wall already. */}
      <Reveal
        shown={choosing}
        fadesOut={sent == null}
        gapBefore={gap}
        layout={moved}
      >
        {rows}
      </Reveal>
      <Reveal
        shown={!answered}
        fadesOut={sent == null}
        gapBefore={gap}
        layout={moved}
      >
        <Button
          label={actionLabel}
          onPress={onAction}
          busy={busy || sent === 'leaving'}
          color="#1565C0"
          textColor="#FFFFFF"
          style={{ alignSelf: 'center' }}
          eases
        />
      </Reveal>
    </Animated.View>
  )
}
