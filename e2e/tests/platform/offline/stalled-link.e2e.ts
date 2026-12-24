import { expect } from 'chai'

import {
  label,
  OFFLINE_LINE,
  offlineGolden,
  offlineLineLit,
  openOfflinePhone,
  pauseMs
} from '../../../rigs/platform/offlineScreens'
import {
  apiRequests,
  NAMES,
  offlineSpec,
  offlineWorld,
  scoringOnline,
  swapSides,
  untilQuiet
} from '../../../rigs/platform/offlineSpec'
import {
  clear,
  drop,
  stall,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import {
  gameWrites,
  type WriteKind,
  writeOrder
} from '../../../rigs/platform/requestLog'
import { recordedSwap } from '../../../rigs/platform/swapTiming'
import {
  DRAIN_MS,
  EXIT_MS,
  type LineSample,
  stallDeadline,
  SWAP_MS,
  withinBudget
} from '../../../rigs/platform/timing'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The scorer on a stalled link: the phone's traffic held 30 s each way
 * (maestro-d traffic shaping), well past the app's 10 s request deadline.
 * Scoring's own offline line waits for the deadline; Confirm Swap, the
 * defensive sheet's Refresh and leaving scoring never wait on the network;
 * and once the link is back, everything queued reaches the stack with the
 * app left in front. Each scenario opens scoring on a fresh world's
 * upcoming game online first, and clears the link whatever happens.
 */

const names = { opened: NAMES.opened, opponent: NAMES.opponent }

export default offlineSpec({
  id: 'platform/offline/stalled-link',
  title:
    'On a stalled link scoring waits only for its deadline, Confirm Swap, Refresh and leaving scoring never wait, and the queue drains without a relaunch',
  fixtures: ['offline-cache'],
  minutes: 15,
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'stall-deadline': ['network-shaping'],
    'swap-stalled': ['network-shaping'],
    'refresh-stalled': ['network-shaping'],
    'exit-stalled': ['network-shaping'],
    'drain-without-relaunch': ['network-shaping']
  },
  scenarios: {
    'stall-deadline': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        // From a quiet phone: a request in flight when the link stalls would
        // reach its own deadline first.
        const since = Date.now()
        let online = 1
        for (let i = 0; i < 120 && online >= 0.3; i++) {
          online = offlineLineLit(await phone.png())
          if (online >= 0.3) await pauseMs(1000)
        }
        await untilQuiet(ctx, since)
        const ball = await phone.waitFor(
          /^Ball$/,
          15000,
          n => (n.type ?? '').includes('Button') || phone.platform === 'android'
        )
        if (ball == null)
          throw new Error('no Ball button for the stalled pitch')
        await stall(phone.m)
        const stalledAt = Date.now()
        await phone.tapNode(ball)
        const pitchedAt = Date.now()
        const samples: LineSample[] = []
        while (Date.now() - stalledAt < 45000) {
          const at = Date.now()
          const lit = offlineLineLit(await phone.png())
          samples.push({ stall: at - stalledAt, pitch: at - pitchedAt, lit })
          const first = samples.find(sample => sample.lit > 0.5)
          if (first != null && at - stalledAt > first.stall + 2000) break
        }
        const verdict = stallDeadline(samples)
        const line = (await phone.nodes()).find(
          n =>
            phone.inTabBar(n) &&
            (label(n) === OFFLINE_LINE || n.id === 'scoringNotice')
        )
        await ctx.checkpoint(
          'offline-line-stalled',
          {
            readBack: async () => {
              expect(online, 'the line is gone online first').lessThan(0.3)
              expect(
                verdict.absentEarly,
                `scoring's offline line is absent until 9 s after the stall: ${verdict.detail}`
              ).equals(true)
              expect(
                verdict.shownInTime,
                `it shows by 13 s after the pitch: ${verdict.detail}`
              ).equals(true)
              expect(line, "the lit band is scoring's own line").not.equals(
                undefined
              )
            },
            golden: await offlineGolden(phone.m)
          },
          phone.m
        )
      })
    },

    'swap-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        // The measured swap puts the opened team up to bat: bring the
        // opponent onto the field first when it is not there.
        if ((await phone.battingFirst(names)) === NAMES.opened) {
          await phone.pitch()
          const first = await recordedSwap(phone, 'swap-stalled-first')
          expect(
            first?.exchanged,
            'the first stalled swap exchanged the sides'
          ).equals(true)
        }
        await phone.pitch()
        const read = await recordedSwap(phone, 'swap-stalled', async () => {
          await ctx.checkpoint(
            'swap-stalled-midway',
            { golden: await offlineGolden(phone.m) },
            phone.m
          )
        })
        const after = await phone.battingFirst(names)
        await ctx.checkpoint(
          'swap-stalled',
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
                read?.sheetOpenMidway,
                'the sheet is closed 2 s after the tap'
              ).equals(false)
              expect(
                read?.painted,
                'the scorer stays drawn, not "Loading game"'
              ).equals(true)
              expect(
                read?.exchanged,
                `the other side is fielding: ${read?.before.join(', ')} -> ${read?.after.join(', ')}`
              ).equals(true)
              expect(after, `${NAMES.opened} bat first after the swap`).equals(
                NAMES.opened
              )
            },
            golden: await offlineGolden(phone.m)
          },
          phone.m
        )
      })
    },

    'refresh-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        const fielder = phone.fielderNodes(await phone.nodes())[0]
        if (fielder == null)
          throw new Error('no fielder nameplate to open the defensive sheet')
        await phone.tapNode(fielder)
        const sheet = await phone.waitFor(
          /^Assign (pitcher|catcher|first base|second base|shortstop|third base|left field|center field|right field)$/,
          10000
        )
        if (sheet?.bounds == null)
          throw new Error('the defensive sheet did not open')
        // Create Player, cancelled, reads the game again behind the sheet. On
        // iOS that sheet over a sheet is not in the hierarchy; its backdrop at
        // the top of the screen cancels it as its Cancel does.
        await phone.tap(
          /^Create Player$/,
          10000,
          n => (n.bounds?.y ?? 0) > phone.screen.height * 0.5
        )
        await pauseMs(1500)
        const nested = (await phone.nodes()).find(
          n =>
            label(n) === 'Cancel' &&
            phone.onScreen(n) &&
            Math.abs((n.bounds?.y ?? 0) - sheet.bounds!.y) > 30
        )
        if (nested != null) await phone.tapNode(nested)
        else
          await phone.m.tapOnPoint(
            tapPoint({
              x: phone.screen.width / 2,
              y: phone.screen.height * 0.12
            })
          )
        await pauseMs(1500)
        const all = await phone.nodes()
        const refreshing = all.some(n =>
          /^Refreshing game\.\.\.$/.test(label(n))
        )
        const choices = all.filter(
          n =>
            label(n).startsWith('Assign ') &&
            (n.type ?? '').includes('Button') &&
            phone.onScreen(n)
        )
        const create = all.find(
          n => label(n) === 'Create Player' && (n.type ?? '').includes('Button')
        )
        await ctx.checkpoint(
          'refresh-stalled',
          {
            expect: [{ text: 'Refreshing game\\.\\.\\.', absent: true }],
            readBack: async () => {
              expect(refreshing, '"Refreshing game..." is not shown').equals(
                false
              )
              expect(choices.length, 'the fielder choices').greaterThan(0)
              expect(
                choices.filter(n => n.enabled === false).length,
                'every fielder choice stays on'
              ).equals(0)
              expect(create?.enabled, 'Create Player stays on').not.equals(
                false
              )
              expect(create, 'Create Player is there').not.equals(undefined)
            },
            golden: await offlineGolden(phone.m)
          },
          phone.m
        )
      })
    },

    'exit-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        await phone.pitch()
        const exited = await phone.exitScoring()
        // tryTap waits 700 ms after its tap; the event screen is asked for
        // from then and must be there at once, painted from the phone.
        const asked = Date.now()
        const left = await phone.waitFor(/^Score$/, 10000)
        const leftMs = left == null ? undefined : Date.now() - asked + 700
        await ctx.checkpoint(
          'exit-stalled',
          {
            expect: [{ text: 'Score' }],
            readBack: async () => {
              expect(exited, 'Exit Current Game').equals(true)
              expect(
                withinBudget(leftMs, EXIT_MS),
                `the event screen shows at once, painted from the phone (${leftMs} ms)`
              ).equals(true)
            },
            golden: await offlineGolden(phone.m)
          },
          phone.m
        )
        expect(
          await phone.openScoring(),
          'scoring reopens on the stalled link'
        ).equals(true)
        await phone.tap(/^Open scoring menu$/)
        await phone.tap(/^Set Team Rosters$/)
        await pauseMs(1000)
        await phone.rosterSide(NAMES.opened)
        await phone.revealAddExisting()
        const roster = await phone.nodes()
        const addExisting = roster.find(n => label(n) === 'Add Existing Player')
        const createPlayer = roster.find(n => label(n) === 'Create Player')
        await ctx.checkpoint(
          'add-existing-stalled',
          {
            expect: [
              { text: 'Add Existing Player' },
              { text: 'Create Player' }
            ],
            readBack: async () => {
              expect(addExisting?.enabled, 'Add Existing is on').not.equals(
                false
              )
              expect(createPlayer?.enabled, 'Create Player is on').not.equals(
                false
              )
            },
            golden: await offlineGolden(phone.m)
          },
          phone.m
        )
      })
    },

    'drain-without-relaunch': async ctx => {
      const world = await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const entered: WriteKind[] = []
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        await phone.pitch()
        entered.push('pitch')
        await swapSides(phone)
        entered.push('swap')
        await drop(phone.m)
        await phone.pitch()
        entered.push('pitch')
        await swapSides(phone)
        entered.push('swap')
        await phone.pitch()
        entered.push('pitch')
        // The app stays in front: the queue must go out on its own.
        const clearedAt = Date.now()
        await clear(phone.m)
        let kinds: WriteKind[] = []
        let quietSince = Date.now()
        while (Date.now() - clearedAt < 90000) {
          const writes = gameWrites(
            await apiRequests(ctx, clearedAt),
            world.upcomingGame
          )
          const now = writes
            .map(row => row.kind)
            .filter((kind): kind is WriteKind => kind !== 'other')
          if (now.length !== kinds.length) {
            kinds = now
            quietSince = Date.now()
          }
          const swaps = kinds.filter(kind => kind === 'swap').length
          if (
            swaps >= 2 &&
            kinds.at(-1) === 'pitch' &&
            Date.now() - quietSince >= 6000
          )
            break
          await pauseMs(3000)
        }
        const rows = gameWrites(
          await apiRequests(ctx, clearedAt),
          world.upcomingGame
        )
        const last =
          rows.length === 0
            ? Infinity
            : Math.max(...rows.map(row => row.at)) - clearedAt
        const order = writeOrder(
          entered,
          rows
            .map(row => row.kind)
            .filter((kind): kind is WriteKind => kind !== 'other')
        )
        await ctx.checkpoint(
          'drained-without-relaunch',
          {
            expect: [{ text: 'Open scoring menu' }],
            readBack: async () => {
              expect(
                order.ok,
                `every queued write, in the order entered: ${order.detail}`
              ).equals(true)
              expect(
                last,
                'the last queued write reaches the stack within 45 s of the clear: a stalled connection is replaced, not waited out'
              ).lessThanOrEqual(DRAIN_MS)
            }
          },
          phone.m
        )
      })
    }
  }
})
