import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { RosterCandidate, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { CandidateCard } from '../components/CandidateCard'
import { PagedListEnd } from '../components/PagedListEnd'
import { useGoneRow } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import type { SuccessNotice } from '../components/SuccessToast'
import { useMotionPreference } from '../components/useMotionPreference'
import { useReducedSwap } from '../components/useReducedSwap'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { usePagedList } from '../hooks/usePagedList'
import { useReadSignal } from '../hooks/useReadSignal'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { whenBack } from '../sync/whenBack'
import { PersonSearch, PersonSearchScene } from './PersonSearchScene'
import { dismissKeyboard } from './SearchDock'

/** The most characters of a name the server takes. */
const QUERY_MAX = 100
const NOBODY: ReadonlySet<string> = new Set()
/**
 * With no signal, how long after one ask the server is asked for again; each
 * time twice as long, up to a minute, unless the network comes back first.
 */
const SIGNAL_MS = 5000
const LONGEST_SIGNAL_MS = 60_000
const candidateId = (candidate: RosterCandidate): string => candidate.userId

export interface AddSeasonPlayerSceneProps {
  client: TeamStationClient
  seasonId: string
  /** Kept drawn while hidden, so it leaves along the path it came by. */
  visible: boolean
  /**
   * Somebody is in the season now. The scene stays, for the next; closed
   * while they are being added, it still says so once they are.
   */
  onAdded: (userId: string) => void
  onClose: () => void
}

/**
 * Add Player for a season: the league's people who are not in it, by name, a
 * page at a time, in the frame of a team's Add Player. A tap adds somebody at
 * once; their card closes, a notice says so, and the scene stays for the
 * next. Somebody new to the league is made in an assessment or a draft.
 */
export function AddSeasonPlayerScene(
  props: AddSeasonPlayerSceneProps
): React.ReactElement {
  const { visible, ...rest } = props
  const { onClose } = rest
  // Each opening starts afresh, even while the last is still on its way out.
  const [opened, setOpened] = useState({ visible, times: 0 })
  if (opened.visible !== visible)
    setOpened({ visible, times: opened.times + (visible ? 1 : 0) })
  return (
    <PersonSearchScene
      visible={visible}
      name="Add Player"
      onBack={onClose}
      onDismiss={onClose}
    >
      <SeasonPeople key={opened.times} {...rest} />
    </PersonSearchScene>
  )
}

function SeasonPeople({
  client,
  seasonId,
  onAdded,
  onClose
}: Omit<AddSeasonPlayerSceneProps, 'visible'>): React.ReactElement {
  const [query, setQuery] = useState('')
  const asked = useDebouncedValue(
    query.trim().slice(0, QUERY_MAX),
    CANDIDATE_DEBOUNCE_MS
  )
  const [offline, setOffline] = useState(client.offline)
  useEffect(() => {
    setOffline(client.offline)
    return client.subscribeOffline(setOffline)
  }, [client])
  // Only a request that gets through tells that the signal is back, and with
  // none the list asks nothing: it is asked for here, at once in a scene
  // opened without it, then as the phone finds a network or comes to the
  // front, and after a while for a server that was down.
  const openedOffline = useRef(client.offline)
  useEffect(() => {
    if (!offline) return
    let over = false
    let after = SIGNAL_MS
    let stop = (): void => undefined
    const wait = (): void => {
      const once = (): void => {
        stop()
        ask()
      }
      const timer = setTimeout(once, after)
      const unwatch = whenBack(once)
      after = Math.min(after * 2, LONGEST_SIGNAL_MS)
      stop = () => {
        clearTimeout(timer)
        unwatch()
      }
    }
    const ask = (): void => {
      client
        .seasonCandidates(seasonId, { q: '' })
        .catch(() => undefined)
        .finally(() => {
          if (!over) wait()
        })
    }
    if (openedOffline.current) ask()
    else wait()
    openedOffline.current = false
    return () => {
      over = true
      stop()
    }
  }, [client, offline, seasonId])
  const signal = useReadSignal(`${seasonId} ${asked}`)
  const list = usePagedList<RosterCandidate>({
    // Back in signal, it is read afresh.
    listKey: `${seasonId} ${offline ? 'offline' : 'online'} ${asked}`,
    keyOf: candidateId,
    auto: !offline,
    read: useCallback(
      async cursor => {
        const page = await client.seasonCandidates(seasonId, {
          q: asked,
          after: cursor ?? undefined,
          signal: signal()
        })
        return { ...page, prevCursor: null, anchorId: null, counts: null }
      },
      [client, seasonId, asked, signal]
    )
  })
  const { rows, loadMore, refresh, remove } = list
  /** Those added, whose cards are closing. */
  const [added, setAdded] = useState(NOBODY)
  const [notice, setNotice] = useState<SuccessNotice>()
  // With Reduce Motion a card does not close: the list fades out as it stood,
  // and back in without it.
  const reduced = useMotionPreference(true)
  const [dropped, setDropped] = useState(0)
  const drop = useCallback(
    (userId: string): void => {
      remove(userId)
      setDropped(count => count + 1)
    },
    [remove]
  )
  const gone = useGoneRow(drop)
  // Once nobody is left, the list gives way to the words for that instead.
  const { drawn, fade } = useReducedSwap(
    rows,
    rows.length === 0 ? undefined : String(dropped)
  )
  const adding = useRef(false)
  const notices = useRef(0)
  const say = useCallback((message: string, tone?: 'error'): void => {
    setNotice({ id: ++notices.current, message, tone })
  }, [])
  const add = useCallback(
    async (candidate: RosterCandidate): Promise<void> => {
      dismissKeyboard()
      if (adding.current) return
      adding.current = true
      try {
        await client.addSeasonPlayer(seasonId, candidate.userId)
        if (reduced) drop(candidate.userId)
        else setAdded(held => new Set(held).add(candidate.userId))
        say(`Added ${candidate.shortName}`)
        onAdded(candidate.userId)
      } catch (caught) {
        say(
          caught instanceof HttpError
            ? caught.message
            : 'Unable to add the player. Please try again.',
          'error'
        )
      } finally {
        adding.current = false
      }
    },
    [client, drop, onAdded, reduced, say, seasonId]
  )
  const card = useCallback(
    (candidate: RosterCandidate) => (
      <Reveal
        shown={!added.has(candidate.userId)}
        onGone={() => {
          gone(candidate.userId)
        }}
      >
        <CandidateCard
          candidate={candidate}
          action="add"
          onPress={() => {
            add(candidate).catch(() => undefined)
          }}
        />
      </Reveal>
    ),
    [added, add, gone]
  )
  const found = useMemo(
    () => ({
      rows: drawn,
      loading: list.loading,
      error:
        list.error == null
          ? undefined
          : list.error instanceof HttpError
            ? list.error.message
            : 'Unable to load players. Please try again.',
      offline,
      query: asked,
      retry: () => {
        refresh().catch(() => undefined)
      }
    }),
    [drawn, list.loading, list.error, offline, asked, refresh]
  )
  return (
    <PersonSearch
      title="Add Player"
      onCancel={onClose}
      query={query}
      onQuery={setQuery}
      found={found}
      keyOf={candidateId}
      renderItem={card}
      extraData={added}
      listStyle={fade}
      none="No other players of this league to add."
      footer={<PagedListEnd list={list} />}
      onEndReached={() => {
        loadMore().catch(() => undefined)
      }}
      notice={notice}
    />
  )
}
