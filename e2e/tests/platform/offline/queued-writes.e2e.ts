import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import type { HarnessContext } from '../../../core/spec'
import { filmForReview } from '../../../core/video'
import {
  enterPlayerName,
  offlineGolden,
  type OfflinePhone,
  openOfflinePhone,
  pauseMs,
  pinRosterEnd
} from '../../../rigs/platform/offlineScreens'
import {
  addCandidate,
  apiAs,
  apiRequests,
  cancelRosters,
  candidateOnOpened,
  NAMES,
  offlineSpec,
  offlineWorld,
  saveRosters,
  scoringOnline,
  searchCandidate,
  stackSql,
  swapSides
} from '../../../rigs/platform/offlineSpec'
import { clear, drop, whileShaped } from '../../../rigs/platform/phoneNetwork'
import {
  gameWrites,
  rosterAdds,
  type WriteKind,
  writeOrder
} from '../../../rigs/platform/requestLog'
import { recordedSwap } from '../../../rigs/platform/swapTiming'
import { SWAP_MS, withinBudget } from '../../../rigs/platform/timing'
import { scorerOn } from '../../../rigs/scoring/scorerSheets'

/**
 * What the scorer enters with the phone's traffic dropped (maestro-d
 * traffic shaping) is kept and queued: a pitch and Confirm Swap never wait,
 * Add Existing finds a player searched for online, Create Player puts a new
 * player in the lineup, Create Team says it waits for the network, and once
 * the link is back every write reaches the stack once, in the order
 * entered. The `offline-cache` world's scenarios are the legacy
 * `offlineDevice` story's; the `coach-game` world's are the legacy offline
 * sync story's (S5 to S7).
 */

const names = { opened: NAMES.opened, opponent: NAMES.opponent }

/** The player Create Player adds with no network. */
const PLAYER = { first: 'Jackie', last: 'Robinson' }
const PLAYER_SHORT = `${PLAYER.first} ${PLAYER.last[0]}`

/** coach-game's game, upcoming and unscored, as the legacy run made it. */
async function coachGame(ctx: HarnessContext): Promise<FixtureManifest> {
  const world = await ctx.fixture('coach-game')
  await stackSql(
    ctx,
    `update games set start_at = now() + interval '1 hour', away_score = null,
       home_score = null, status = 'scheduled' where id = $1`,
    [world.ids.game]
  )
  return world
}

/** What the stack holds, read as the scorekeeper reads it. */
async function serverView(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{ named: number; pitches: number; inLineups: number }> {
  const account = world.accounts.scorekeeper
  const get = async (path: string): Promise<unknown> =>
    await apiAs(ctx, account, path)
  // The scorekeeper keeps Home's roster alone (coach-game joins them to no
  // other team), so Home's is the roster a player of theirs is created on
  // and the only one whose full names they may read: Away's answers 404.
  const roster = (await get(
    `/teams/${world.ids.homeTeam}/roster?includeFullNames=true`
  )) as unknown[]
  const named = roster.filter(entry =>
    JSON.stringify(entry).includes(PLAYER.last)
  )
  const events = (await get(`/games/${world.ids.game}/events`)) as {
    plays?: Array<{ playEvents?: unknown[] }>
    currentPlay?: { playEvents?: unknown[] } | null
  }
  const lineups = JSON.stringify(await get(`/games/${world.ids.game}/lineups`))
  const ids = named.map(entry =>
    String((entry as { gumboId?: number }).gumboId)
  )
  return {
    named: named.length,
    // A pitch that ends no at-bat is in the current play.
    pitches: [...(events.plays ?? []), events.currentPlay ?? {}].reduce(
      (sum, play) => sum + (play.playEvents?.length ?? 0),
      0
    ),
    inLineups: ids.filter(id => lineups.includes(id)).length
  }
}

/** Signs in, syncs Home and Schedule online, then drops and relaunches. */
async function syncedThenDropped(phone: OfflinePhone): Promise<void> {
  await phone.waitFor(/^Hosts$/, 30000)
  await phone.openTabRoot('schedule')
  await phone.waitFor(/^Visitors/, 30000)
  // Prefetch runs after Home's lists: time for it to store the game.
  await pauseMs(10000)
  await drop(phone.m)
  await phone.relaunch(4000)
}

/** Offline: the game's scoring, Create Player, him into the lineup, a pitch. */
async function createPlayerOffline(
  ctx: HarnessContext,
  phone: OfflinePhone,
  nonce: string
): Promise<void> {
  const { m } = phone
  await phone.openTabRoot('schedule')
  await m.tapOn({ text: 'Visitors' })
  await m.tapOn({ text: 'Score' })
  await m.tapOn({ text: 'Full game scoring' })
  await m.extendedWaitUntil({ visible: { text: 'Ball' }, timeout: 30000 })
  await m.tapOn({ text: 'Open scoring menu' })
  await m.tapOn({ text: 'Set Team Rosters' })
  // With a full roster the button sits below the fold on a shorter phone.
  const row = await phone.revealAboveFooter('Create Player')
  if (row == null) throw new Error('Create Player never cleared the footer')
  await phone.tapNode(row)
  // The sheet rig finds each field by its label, waits for it and the
  // keyboard to hold still, types and reads back: raw typing drops keys on
  // iOS 27 while the keyboard settles.
  const sheet = scorerOn(m, ctx.surface, ctx.stack.origin, name =>
    ctx.artifact(name)
  )
  await enterPlayerName(sheet, PLAYER)
  // Return moves on to the jersey, whose number pad only its Done closes:
  // Return never does, and the sheet's button sits under the keyboard.
  // On Android Return leaves the jersey with no Done to tap, its keyboard
  // down on a Galaxy S23 (Android 16). A phone that may still show the
  // number pad gets Enter again, the pad's Done (the jersey blurs on
  // submit), as the button's tap below would land on a key. Never Back
  // (hideKeyboard): over this Modal a Back the keyboard does not take
  // closes the sheet (keyboardAwayStep), and a Galaxy S23 has said yes for
  // a keyboard already going away.
  await m.pressKey({ key: 'Enter' })
  if (phone.platform === 'ios') await m.tapOn({ text: 'Done' })
  else if ((await keyboardShowing(m)) !== false)
    await m.pressKey({ key: 'Enter' })
  // Create Player is also the sheet's title and the roster's row behind it:
  // the sheet's own button is the topmost.
  // Filmed: his card fades in as the cards after it make room.
  await filmForReview(
    m,
    ctx.runDir,
    `roster-card-joins-${phone.platform === 'android' ? 'android' : 'ios'}`,
    async () => {
      // The film's first frames can come a second after its start.
      await pauseMs(1000)
      await phone.tapTopButton(/^Create Player$/)
      await m.extendedWaitUntil({
        visible: { text: PLAYER_SHORT },
        timeout: 15000
      })
      // Through the cards' slide to rest.
      await pauseMs(1000)
    },
    ctx.degrade
  )
  // The same rows framed on every run: the list resting at its end.
  await pinRosterEnd(phone)
  // No picture on an iPhone: its list comes to rest at either of two places a
  // pixel apart at its end, which is more of the picture than may differ. The
  // lineup's picture shows him there.
  await ctx.checkpoint(
    'roster-offline',
    {
      expect: [{ text: PLAYER_SHORT }, { text: 'Add Existing Player' }],
      ...(phone.platform === 'ios'
        ? {}
        : { golden: await offlineGolden(phone, nonce) })
    },
    m
  )
  // A narrow phone shows the sheet as tabs, opened on Roster, where a tap
  // edits the player: the lineup is its own tab there.
  if ((await phone.find(/^Lineup$/)) != null)
    await m.tapOn({ text: '^Lineup$' })
  // A tap puts him at the end of the lineup; a quick swipe scrolls it.
  await m.tapOn({ text: PLAYER_SHORT })
  await pauseMs(1000)
  await m.swipe({ start: '75%,75%', end: '75%,40%', duration: 150 })
  // The roster column lists only players outside the lineup: he shows once.
  await m.extendedWaitUntil({ visible: { text: PLAYER_SHORT }, timeout: 10000 })
  await pauseMs(1000)
  await ctx.checkpoint(
    'lineup-offline',
    {
      expect: [{ text: PLAYER_SHORT }, { text: 'Save Rosters' }],
      golden: await offlineGolden(phone, nonce)
    },
    m
  )
  await m.tapOn({ text: 'Save Rosters' })
  await m.extendedWaitUntil({ visible: { text: 'Ball' }, timeout: 15000 })
  await m.tapOn({ text: 'Ball' })
  await pauseMs(2000)
  await ctx.checkpoint(
    'scoring-offline',
    {
      expect: [{ text: 'Ball' }, { text: 'Open scoring menu' }],
      golden: await offlineGolden(phone, nonce)
    },
    m
  )
  await m.tapOn({ text: 'Open scoring menu' })
  await m.tapOn({ text: 'Exit Current Game' })
  await m.extendedWaitUntil({ visible: { text: 'Box score' }, timeout: 15000 })
}

/** Waits up to 90 s for the game's writes and the roster add after `since`. */
async function drained(
  ctx: HarnessContext,
  since: number,
  gameId: string,
  swaps: number,
  teamId?: string
): Promise<void> {
  let count = -1
  let quietSince = Date.now()
  while (Date.now() - since < 90000) {
    const rows = await apiRequests(ctx, since)
    const writes = gameWrites(rows, gameId)
    if (writes.length !== count) {
      count = writes.length
      quietSince = Date.now()
    }
    const complete =
      writes.filter(row => row.kind === 'swap').length >= swaps &&
      (teamId == null || rosterAdds(rows, teamId).length > 0)
    if (complete && Date.now() - quietSince >= 6000) return
    await pauseMs(3000)
  }
}

export default offlineSpec({
  id: 'platform/offline/queued-writes',
  title:
    'With the network dropped, pitches, swaps, Add Existing and Create Player are kept and queued, and reach the server once, in order',
  fixtures: ['offline-cache', 'coach-game'],
  minutes: 20,
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'swap-offline': ['network-shaping'],
    'add-existing-offline': ['network-shaping'],
    'drain-in-order': ['network-shaping'],
    'create-player-offline': ['network-shaping'],
    'create-team-offline': ['network-shaping'],
    'drain-once': ['network-shaping']
  },
  scenarios: {
    'swap-offline': async ctx => {
      const world = await offlineWorld(ctx)
      const { nonce } = world.manifest
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await drop(phone.m)
        const first = await phone.battingFirst(names)
        await phone.pitch()
        const read = await recordedSwap(phone, 'swap-offline')
        await ctx.checkpoint(
          'swap-offline',
          {
            expect: [{ text: 'Open scoring menu' }],
            readBack: async () => {
              expect(read, 'the sheet offers Confirm Swap').not.equals(
                undefined
              )
              expect(
                withinBudget(read?.timing.ms, SWAP_MS),
                `the swap is drawn without waiting on the link (within ${SWAP_MS} ms of the tap): ${read?.timing.detail}`
              ).equals(true)
              expect(
                read?.painted,
                'the scorer stays drawn, not "Loading game"'
              ).equals(true)
              expect(
                read?.exchanged,
                `the other side is fielding: ${read?.before.join(', ')} -> ${read?.after.join(', ')}`
              ).equals(true)
            },
            golden: await offlineGolden(phone, nonce)
          },
          phone.m
        )
        const after = await phone.battingFirst(names)
        const next = await phone.pitch()
        await ctx.checkpoint(
          'after-swap-pitch-offline',
          {
            readBack: async () => {
              expect(first, 'a side batted first').not.equals(undefined)
              expect(after, 'the sides are exchanged').not.equals(first)
              expect(next, 'the next pitch is taken').matches(/^Undo /)
            },
            golden: await offlineGolden(phone, nonce)
          },
          phone.m
        )
      })
    },

    'add-existing-offline': async ctx => {
      const world = await offlineWorld(ctx)
      const { nonce } = world.manifest
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        // Searched for once online, so the phone keeps him.
        expect(await searchCandidate(phone), 'listed online').equals(true)
        await cancelRosters(phone)
        await drop(phone.m)
        const listed = await searchCandidate(phone, 10000)
        const added = listed && (await addCandidate(phone))
        await ctx.checkpoint(
          'add-existing-offline',
          {
            expect: [{ text: 'Save Rosters' }],
            readBack: async () => {
              expect(
                listed,
                `Add Existing lists ${NAMES.candidate} offline`
              ).equals(true)
              expect(
                added,
                `${NAMES.candidate} is on ${NAMES.opened}'s side of Set Team Rosters`
              ).equals(true)
            },
            golden: await offlineGolden(phone, nonce)
          },
          phone.m
        )
        await saveRosters(phone)
      })
    },

    'drain-in-order': async ctx => {
      const world = await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const entered: WriteKind[] = []
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        expect(await searchCandidate(phone), 'listed online').equals(true)
        await cancelRosters(phone)
        await drop(phone.m)
        for (const kind of [
          'pitch',
          'swap',
          'pitch',
          'swap',
          'pitch'
        ] as const) {
          if (kind === 'pitch') await phone.pitch()
          else await swapSides(phone)
          entered.push(kind)
        }
        expect(await searchCandidate(phone, 10000), 'listed offline').equals(
          true
        )
        expect(await addCandidate(phone), 'added offline').equals(true)
        await saveRosters(phone)
        const clearedAt = Date.now()
        await clear(phone.m)
        await drained(ctx, clearedAt, world.upcomingGame, 2, world.openedTeam)
        const rows = await apiRequests(ctx, clearedAt)
        const order = writeOrder(
          entered,
          gameWrites(rows, world.upcomingGame)
            .map(row => row.kind)
            .filter((kind): kind is WriteKind => kind !== 'other')
        )
        const adds = rosterAdds(rows, world.openedTeam)
        const onTeam = await candidateOnOpened(ctx, world)
        await ctx.checkpoint(
          'drained-in-order',
          {
            readBack: async () => {
              expect(
                order.ok,
                `the pitches and swaps arrive in the order entered: ${order.detail}`
              ).equals(true)
              expect(
                adds.length,
                `the queued add to ${NAMES.opened}'s roster arrives`
              ).greaterThan(0)
              expect(
                onTeam,
                `${NAMES.candidate} plays on ${NAMES.opened} on the server`
              ).equals('player')
            }
          },
          phone.m
        )
      })
    },

    'create-player-offline': async ctx => {
      const world = await coachGame(ctx)
      const phone = await openOfflinePhone(ctx, 'scorekeeper')
      await whileShaped(phone.m, async () => {
        await syncedThenDropped(phone)
        await createPlayerOffline(ctx, phone, world.nonce)
      })
    },

    'create-team-offline': async ctx => {
      const world = await coachGame(ctx)
      const phone = await openOfflinePhone(ctx, 'scorekeeper')
      await whileShaped(phone.m, async () => {
        await syncedThenDropped(phone)
        await phone.openTabRoot('home')
        await phone.m.tapOn({ text: 'Create Team' })
        await phone.m.extendedWaitUntil({
          visible: { id: 'offlineCreateMessage' },
          timeout: 10000
        })
        await pauseMs(500)
        await ctx.checkpoint(
          'create-offline',
          {
            expect: [
              { id: 'offlineCreateMessage' },
              { text: "Available when you're back online." },
              { text: 'Team name', absent: true }
            ],
            golden: await offlineGolden(phone, world.nonce)
          },
          phone.m
        )
      })
    },

    'drain-once': async ctx => {
      const world = await coachGame(ctx)
      const before = await serverView(ctx, world)
      const phone = await openOfflinePhone(ctx, 'scorekeeper')
      await whileShaped(phone.m, async () => {
        await syncedThenDropped(phone)
        await createPlayerOffline(ctx, phone, world.nonce)
        await clear(phone.m)
        // Home's foreground read succeeds, which wakes the queue.
        await phone.m.extendedWaitUntil({
          notVisible: { id: 'offlineBanner' },
          timeout: 120000
        })
        await drained(ctx, Date.now() - 120000, world.ids.game, 0)
        const after = await serverView(ctx, world)
        // The masks are made from the tree, and an Android phone's has been
        // read while the page before was still in it and the Live pill not yet.
        await phone.m.assertVisible({ id: 'game-hero-replay', timeout: 30000 })
        await ctx.checkpoint(
          'drained-once',
          {
            expect: [{ id: 'offlineBanner', absent: true }],
            readBack: async () => {
              expect(
                after.named - before.named,
                `one new player named ${PLAYER.last}`
              ).equals(1)
              expect(after.pitches - before.pitches, 'one new pitch').equals(1)
              expect(
                after.inLineups - before.inLineups,
                'the new player is in the lineup'
              ).equals(1)
            },
            // The game's Live pill breathes: caught mid-breath it alone is
            // more of the picture than may differ.
            golden: await offlineGolden(phone, world.nonce, [
              'game-hero-replay'
            ])
          },
          phone.m
        )
      })
    }
  }
})
