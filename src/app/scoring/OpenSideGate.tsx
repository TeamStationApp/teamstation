import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text } from 'react-native'

import {
  type GameDetail,
  type SaveLineupsBody,
  sidesSettled,
  type TeamStationClient
} from '../../common/api'
import { openSidesOf } from '../../common/openSides'
import type { Side } from '../../common/scoring/state'
import { Button } from '../components/Button'
import { CancelAction } from '../components/CancelAction'
import { FadingReveal, FadingText } from '../components/FadingText'
import { useModalPresence } from '../components/modalPresence'
import { Reveal } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { Sheet } from '../components/Sheet'
import { usePhoneOffline } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { type GameChanges, listen } from './rosterLive'

/** What the gate stands in front of: the scoring screen, or Coach Game. */
export type OpenSidePurpose = 'score' | 'lineup'

export const ONE_SIDE_TBD = 'The opponent is TBD'
export const BOTH_SIDES_TBD = 'Both teams are TBD'
export const CHOOSE_TEAM = 'Choose team'
export const SCORE_AGAINST_TBD = 'Score against TBD'
export const LINEUP_AGAINST_TBD = 'Set lineup against TBD'
export const OPEN_SIDE_CANCEL = 'Cancel'
export const OPEN_SIDE_OFFLINE =
  'Go online to start scoring a game whose team is TBD.'

/** A game one of whose sides is open, as a screen asks about it once. */
export interface OpenSideAsk {
  game: GameDetail
  /**
   * The gate's `key`: a gate is left once, for good, so each time a screen
   * reads the game open it asks with one of its own. The read can answer
   * before the screen has been drawn without the last one.
   */
  key: number
}

/** What a screen asks about now, and how it asks about a game, or stops. */
export function useOpenSideAsk(): [
  OpenSideAsk | undefined,
  (game: GameDetail | undefined) => void
] {
  const [ask, setAsk] = useState<OpenSideAsk>()
  const asks = useRef(0)
  const askAbout = useCallback((game: GameDetail | undefined): void => {
    setAsk(game == null ? undefined : { game, key: ++asks.current })
  }, [])
  return [ask, askAbout]
}

/** What the gate says, for the scoring screen and for a coach's lineup. */
export const OPEN_SIDE_TEXT: Record<OpenSidePurpose, string> = {
  score:
    'Choose the team in Game Settings before you score. Scoring now plays this game against a placeholder team named TBD, and the team cannot be chosen after that.',
  lineup:
    'Choose the team in Game Settings before you set a lineup. Saving a lineup now plays this game against a placeholder team named TBD, and the team cannot be chosen after that.'
}

export interface OpenSideGateProps {
  client: TeamStationClient
  /** The game read, one of whose sides is open. */
  game: GameDetail
  purpose: OpenSidePurpose
  /** The app's game socket: another device may name or fill the side. */
  socket?: GameChanges
  /**
   * The lineup the first scoring write saves, of the game just read, on the
   * lineups digest just read: by default the first open side's, empty, which
   * is all its new placeholder team (no roster) can field. A coach who does
   * not score may save only his own team's, and the server takes that only
   * with every available player of it, so Coach Game gives the lineup its
   * editor would first save (`firstLineupBody`), or none once his team plays
   * in the game no more: then nothing is saved.
   */
  lineup?: (
    base: string,
    game: GameDetail
  ) => Promise<SaveLineupsBody | undefined>
  /** Opens Game Settings for the game; without it, no Choose team. */
  onChooseTeam?: () => void
  /** The game's sides were filled or named: open it again. */
  onFilled: () => void
  onCancel: () => void
}

/** How the sheet is left: the prop called once it has gone. */
type Choice = 'onCancel' | 'onChooseTeam' | 'onFilled'

/**
 * The sheet that asks before scoring, or a coach's lineup, of a game whose
 * side is open (TBD). Its write, a lineup of one side, is the first scoring
 * write, which gives every open side a placeholder team named TBD; the game
 * is then read again, so its stored copy has the filled sides, and opened
 * again. The write names the sides it read open, and the server refuses it
 * when it is not the one to fill them, so it never replaces a lineup somebody
 * else set meanwhile: the game is then opened as it stands. A write refused
 * otherwise, or with no answer, fills nothing, and none is kept to be sent
 * later: its line says so, and the game stays open.
 *
 * Each way out hides the sheet first, and is taken once it has gone. While it
 * is up it follows the game: once no side is open any more, whoever named or
 * filled it, it leaves as after its own write.
 */
export function OpenSideGate(props: OpenSideGateProps): React.ReactElement {
  const { client, game, purpose, socket } = props
  const { onCancel, onChooseTeam, onFilled } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const offline = usePhoneOffline(client)
  const presence = useModalPresence()
  // Its screen sliding out, or under another, takes the sheet with it.
  const sceneShown = useSceneShown()
  const [up, setUp] = useState(true)
  const [open, setOpen] = useState(() => openSidesOf(game).length)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const ways = useRef({ onCancel, onChooseTeam, onFilled })
  ways.current = { onCancel, onChooseTeam, onFilled }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(timer.current)
    }
  }, [])

  // The first way out tapped, taken once, when the sheet has gone.
  const chosen = useRef<Choice>(undefined)
  const taken = useRef(false)
  const take = (): void => {
    if (chosen.current == null || taken.current) return
    taken.current = true
    clearTimeout(timer.current)
    ways.current[chosen.current]?.()
  }
  const leave = (choice: Choice): void => {
    if (!alive.current || chosen.current != null) return
    chosen.current = choice
    setUp(false)
    // Should the sheet never say it has gone: the time `Modal` gives it.
    timer.current = setTimeout(take, presence.dismissMs * 4)
  }

  // How many sides a read made during the write left open: it waits for it.
  const writing = useRef(false)
  const heard = useRef<number>(undefined)
  const follow = (sides: number): void => {
    if (writing.current) heard.current = sides
    else if (sides === 0) leave('onFilled')
    else setOpen(sides)
  }
  const followNow = useRef(follow)
  followNow.current = follow
  useEffect(() => {
    if (!up) return
    let live = true
    let asked = 0
    let answered = 0
    const read = (): void => {
      const request = ++asked
      client
        .game(game.id)
        .then(now => {
          // One answered after a later one tells nothing new.
          if (!live || request < answered) return
          answered = request
          followNow.current(openSidesOf(now).length)
        })
        .catch(() => undefined)
    }
    const stop =
      socket == null
        ? () => undefined
        : listen(socket, game.id, event => {
            if (
              event.type === 'resync' ||
              (event.type === 'change' && event.kind === 'game')
            )
              read()
          })
    // The game may be a stored copy, or have changed before anybody listened.
    read()
    return () => {
      live = false
      stop()
    }
  }, [client, socket, game.id, up])

  const fill = async (): Promise<void> => {
    // The game as the server holds it now, not the copy this screen opened,
    // which may be stale: another phone may have filled it, or Game Settings
    // named its team, since. Then there is nothing to fill, and a lineup
    // saved on a fresh digest would replace the one set there: open it.
    // Its lineups are read beside it, and are of no use, nor their failure,
    // once no side is open.
    const asked = client.game(game.id)
    const lineups = client.gameLineups(game.id)
    lineups.catch(() => undefined)
    const now = await asked
    const sides = openSidesOf(now)
    const side: Side | undefined = sides[0]
    if (side == null) return
    const read = await lineups
    const body =
      props.lineup != null
        ? await props.lineup(read.digest, now)
        : {
            side,
            base: read.digest,
            players: [],
            battingOrder: [],
            defense: {}
          }
    if (body == null) return
    // Never kept to be sent later: with no answer the scorer reads so here,
    // and a write sent once they had chosen the team or left would give the
    // side a placeholder for good.
    try {
      await client.saveLineups(
        game.id,
        { ...body, openSides: sides },
        { unqueued: true }
      )
    } catch (error) {
      if (!sidesSettled(error)) throw error
      // Somebody else filled or named a side since that read. With none open
      // the game is opened as they left it; with one still open, the sheet
      // asks again about the game as it is now.
      const left = openSidesOf(await client.game(game.id)).length
      if (left === 0) return
      heard.current = left
      throw error
    }
    // The filled sides, stored where the screen reads the game from.
    await client.game(game.id)
  }
  const confirm = (): void => {
    if (writing.current || chosen.current != null) return
    writing.current = true
    heard.current = undefined
    setBusy(true)
    setProblem(undefined)
    fill()
      .then(() => {
        // Still busy as it leaves: its buttons do not change on the way.
        leave('onFilled')
      })
      .catch((caught: unknown) => {
        writing.current = false
        setBusy(false)
        if (heard.current != null) followNow.current(heard.current)
        // Named or filled meanwhile, it leaves: the refusal is of no use.
        if (chosen.current != null) return
        setProblem(
          caught instanceof Error && caught.message !== ''
            ? caught.message
            : 'That did not work. Retry.'
        )
      })
  }

  const action = purpose === 'score' ? SCORE_AGAINST_TBD : LINEUP_AGAINST_TBD
  const gap = theme.rem(theme.spaceMdRem)
  return (
    <Sheet
      visible={up && sceneShown}
      onClose={() => {
        leave('onCancel')
      }}
      onDismiss={take}
      closeLabel={OPEN_SIDE_CANCEL}
      closeRole="button"
      closable={!busy}
      style={styles.sheet}
      testID="openSideGate"
    >
      {/* At the largest text sizes the words scroll above the buttons. */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.words}>
        <FadingText accessibilityRole="header" style={styles.title}>
          {open > 1 ? BOTH_SIDES_TBD : ONE_SIDE_TBD}
        </FadingText>
        <Text style={styles.body}>{OPEN_SIDE_TEXT[purpose]}</Text>
        <Reveal shown={offline} gapBefore={gap}>
          <Text style={styles.offline}>{OPEN_SIDE_OFFLINE}</Text>
        </Reveal>
        <FadingReveal
          testID="open-side-problem"
          id={problem ?? ''}
          shown={problem != null}
          gapBefore={gap}
        >
          <Text accessibilityRole="alert" style={styles.problem}>
            {problem}
          </Text>
        </FadingReveal>
      </ScrollView>
      <Button
        label={action}
        accessibilityLabel={action}
        color={theme.scoringSurface.dangerFill}
        textColor={theme.scoringDecisionText}
        busy={busy}
        disabled={offline}
        onPress={confirm}
      />
      {onChooseTeam != null && (
        <Button
          label={CHOOSE_TEAM}
          accessibilityLabel={CHOOSE_TEAM}
          kind="secondary"
          disabled={busy}
          onPress={() => {
            leave('onChooseTeam')
          }}
        />
      )}
      <CancelAction
        destructivePrimary
        label={OPEN_SIDE_CANCEL}
        accessibilityLabel={OPEN_SIDE_CANCEL}
        disabled={busy}
        onPress={() => {
          leave('onCancel')
        }}
      />
    </Sheet>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // On Coach Game's own surface the app's card colour is the secondary
  // button's fill: there the card is the one its discard question has.
  sheet: {
    backgroundColor:
      theme.scoringSheet === true
        ? theme.scoringSurface.background
        : theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor:
      theme.scoringSheet === true
        ? theme.scoringSurface.border
        : theme.defaultBorderColor,
    maxHeight: '95%' as const,
    padding: theme.rem(theme.spaceLgRem),
    gap: theme.rem(theme.spaceMdRem)
  },
  scroll: { flexShrink: 1, flexGrow: 0 },
  words: { gap: theme.rem(theme.spaceMdRem) },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  body: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  offline: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  problem: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
