import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { type FieldRef, typeIntoField } from '../../../core/typeInto'
import type { GoldenOptions } from '../../../core/visual'
import { navTab } from '../../../rigs/app/navTab'
import { fieldRef, PLAYER_ENTRY, PLAYER_FORM } from '../../../rigs/appFieldIds'
import {
  apiAs,
  APP_CARET,
  caretSeen,
  home,
  keyboardAwayForChoice,
  labels,
  type Node,
  nodesOn,
  onScreen,
  openFalcons,
  openFalconsSettings,
  openRosters,
  pinUnderHeader,
  SCORING_CARET,
  settle,
  signedInPhone,
  STATUS_BAR_VARIES,
  tap,
  tapAboveTabBar,
  teamName
} from '../../../rigs/platform/existingPlayerNative'
import {
  keepScreen,
  pictureInPlace,
  pinToPixel
} from '../../../rigs/platform/pinnedPage'
import { seedGolden } from '../../../rigs/platform/seedMasks'
import { backFromRosters } from '../../../rigs/scoring/rosterFooter'

/**
 * Adding players who already exist, on the TeamStation app: the scoring
 * Set Team Rosters' Add Existing Player and pool, team settings' Create
 * Player and Add Player, Player Settings, and the guardian's Reject of an
 * add. Each scenario seeds its own `existing-player` world; the Reject's
 * add is made through the API first, as the coach.
 */

/**
 * A golden of the phone's screen now, with what differs from seed to seed
 * masked: the names carrying the world's nonce, the Falcons' and Herons'
 * tiles (tinted from their ids), every person's emblem (from theirs) and
 * the texts `clock` matches, which the run's clock writes; and the phone's
 * own status bar allowed for.
 */
async function golden(
  m: any,
  world: FixtureManifest,
  clock: RegExp[] = []
): Promise<GoldenOptions> {
  return {
    ...(await seedGolden(m, {
      nonce: world.nonce,
      texts: ['RF', 'LH'],
      ids: ['emblem'],
      patterns: clock
    })),
    excludeIosStatusBar: true,
    ...STATUS_BAR_VARIES
  }
}

/**
 * A notice's time stamp, `Dec 3, 2026, 12:49 PM` (`inviteDate`, by the
 * phone's locale: iOS may say `at` for the comma, and ICU puts a narrow
 * no-break space before the meridiem), and the line that says until when
 * an add can be rejected, three months on from it.
 */
const SENT_AT = /[A-Z][a-z]{2} \d{1,2}, \d{4}(,| at) \d{1,2}:\d{2}.?[AP]M/
const REJECT_UNTIL = /You can reject this until .+/

/** `options` with each notice card on the screen masked whole, by its id. */
function withNoticeMasked(options: GoldenOptions): GoldenOptions {
  return {
    ...options,
    mask: [...(options.mask ?? []), { id: 'notification-row-.*' }]
  }
}

/**
 * Types `text` into the scoring field the scenario has just focused. An
 * iPhone on iOS 27 drops keys of a whole string (jersey "5" for "50"), so
 * there it is read back and a dropped key typed again.
 */
async function typeInScoring(
  ctx: HarnessContext,
  m: any,
  field: FieldRef,
  text: string
): Promise<void> {
  if (ctx.surface === 'ios-app') await typeIntoField(m, field, text)
  else await m.inputText({ text })
}

/** The scoring sheet's search field, found by its label. */
const SEARCH = fieldRef('Search players')
/** The scoring bar's line once the server has his add: his guardians know. */
const TOLD = '.*Mookie B was added\\. Their guardians were notified\\..*'

/** The Falcons' roster as their coach reads it through the API. */
async function falconsRoster(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const api = await apiAs(ctx, world.accounts.coach)
  return JSON.stringify(
    await api(`/teams/${world.ids.falcons}/roster?includeFullNames=true`)
  )
}

export default defineHarness({
  id: 'platform/existing-player/native-adds',
  title:
    'A coach adds existing players from scoring and team settings, saves a player, and a guardian rejects an add, on the app',
  kind: 'e2e',
  covers: [
    'src/app/components/SuccessToast.tsx',
    'src/app/components/keyboardGap.ts',
    'src/app/components/noticeKeyboard.native.ts',
    'src/app/scoring/ExistingPlayerSheet.tsx',
    'src/app/scoring/PlayerEntrySheet.tsx',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/screens/AddPlayerScene.tsx',
    'src/app/screens/CreatePlayerScreen.tsx',
    'src/server/teams/addExistingPlayer.ts',
    'src/server/users/rosterCandidates.ts'
  ],
  stack: 'isolated',
  fixtures: ['existing-player'],
  exclusive: false,
  surfaces: {
    // Set Team Rosters opens inside scoring, which draws in 3D: a GPU, so
    // a physical phone.
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'scoring-rosters-add-existing': async ctx => {
      const world = await ctx.fixture('existing-player')
      const { m } = await signedInPhone(ctx, 'coach')
      await openRosters(ctx, m, world)
      await tap(m, 'Home Team')
      await ctx.checkpoint('set-rosters-open', {
        expect: [{ text: 'Roster' }, { text: 'Away Team' }],
        golden: await golden(m, world)
      })
      await m.scrollUntilVisible({ element: { text: 'Add Existing Player' } })
      await ctx.checkpoint('roster-bottom', {
        expect: [{ text: 'Add Existing Player' }],
        golden: await golden(m, world)
      })
      await tap(m, 'Add Existing Player')
      // Each card is one control to a screen reader; its affiliation line
      // shows in the golden.
      await m.assertVisible({ text: 'Choose Aaron J', timeout: 15000 })
      await ctx.checkpoint('existing-player-list', {
        expect: [{ text: 'Choose Aaron J', timeout: 15000 }],
        golden: await golden(m, world)
      })
      await tap(m, 'Search players')
      const caret =
        ctx.surface === 'ios-app' ? await caretSeen(m, SCORING_CARET) : 31
      await ctx.checkpoint('existing-player-keyboard', {
        expect: [{ text: 'Search players' }],
        readBack: async () => {
          // The scoring caret is the surface's accent (iOS reads its colour).
          expect(caret, 'caret pixels in the accent').greaterThan(30)
        }
      })
      // The coach reads him short, so he is found by the name shown.
      await typeInScoring(ctx, m, SEARCH, 'mookie')
      await m.assertVisible({ text: 'Choose Mookie B', timeout: 15000 })
      await keyboardAwayForChoice(ctx, m)
      await tap(m, 'Choose Mookie B')
      await ctx.checkpoint('add-to-roster-sheet', {
        // No golden: the page behind shows around the form, with the player's
        // own colour and the seed's names, and the tree of a phone with the
        // form open does not list them for a mask.
        expect: [{ text: 'Add to Roster' }, { text: 'Add as Pool Player' }]
      })
      await tap(m, 'Jersey Number')
      await typeInScoring(ctx, m, PLAYER_ENTRY.jersey, '50')
      if (ctx.surface === 'ios-app') {
        await m.hideKeyboard()
        await tap(m, 'Add to Roster')
      } else {
        // Android's hideKeyboard sends Back, which the sheet's Modal takes
        // and closes on when no keyboard is up. Enter is the field's Done:
        // it puts a keyboard away and leaves the sheet alone.
        await m.pressKey({ key: 'Enter' })
        await settle(m)
        // The sheet's title reads Add to Roster too; the button is below.
        await m.tapOn({
          text: 'Add to Roster',
          below: { text: 'Jersey Number' },
          retryTapIfNoChange: false
        })
        await settle(m)
      }
      // Who was told shows for some seconds once the server has the add,
      // over the line that stays: seen first, then the page as it stands.
      await m.assertVisible({ text: TOLD, timeout: 15000 })
      await m.assertNotVisible({ text: TOLD, timeout: 30000 })
      await ctx.checkpoint('added-roster-player', {
        expect: [
          { text: 'Mookie B was added\\.' },
          { text: 'Mookie B, jersey 50.*' }
        ]
        // No golden while his new row shows no hands, which the add knows.
      })
      await tap(m, 'Away Team')
      await m.scrollUntilVisible({ element: { text: 'Add Existing Player' } })
      await tapAboveTabBar(m, 'Add Existing Player')
      await tap(m, 'Search players')
      await typeInScoring(ctx, m, SEARCH, 'freddie')
      await m.assertVisible({ text: 'Choose Freddie F', timeout: 15000 })
      await keyboardAwayForChoice(ctx, m)
      await tap(m, 'Choose Freddie F')
      // The coach does not manage the Herons: only the pool is offered.
      expect(
        !(await onScreen(m, /^Add to Roster$/)) ||
          (await onScreen(m, /^Add as Pool Player$/)),
        'the Herons offer the pool'
      ).equals(true)
      await tap(m, 'Add as Pool Player')
      await m.assertVisible({ text: '.*Freddie F was added.*', timeout: 15000 })
      await ctx.checkpoint('added-pool-player', {
        expect: [
          { text: '.*Freddie F was added.*', timeout: 15000 },
          { text: '.*game-only player.*' }
        ],
        golden: await golden(m, world)
      })
      await tap(m, 'Save Rosters')
      await settle(m, 3000)
      await tap(m, 'Open scoring menu')
      await tap(m, 'Set Team Rosters')
      // Reopened, the roster reads full names to a roster manager.
      await tap(m, 'Home Team')
      await ctx.checkpoint('home-roster-saved', {
        expect: [{ text: 'Mookie B\\w*, jersey 50.*' }],
        readBack: async () => {
          expect(await falconsRoster(ctx, world)).includes(
            world.ids.mookieBetts
          )
        }
      })
      await tap(m, 'Away Team')
      await ctx.checkpoint('away-roster-saved', {
        expect: [{ text: 'Freddie F, .*game-only player.*' }]
      })
      await backFromRosters(m)
    },

    'team-settings-create-and-add': async ctx => {
      const world = await ctx.fixture('existing-player')
      const { m, appId } = await signedInPhone(ctx, 'coach')
      await openFalconsSettings(ctx, m, appId, world)
      // Team management at the same place every run, under the header with
      // its section title, all four rows clear of the floating tab bar.
      await pinUnderHeader(m, 'Add Person to Team.*')
      await ctx.checkpoint('team-management', {
        expect: [
          { text: 'Add Person to Team.*' },
          { text: 'Create Invite Link.*' },
          { text: 'Add Player.*' },
          { text: 'Create Player.*' }
        ],
        // No picture on iOS: the page is pinned here by the tree, to within a
        // point, and a pixel off moves every glyph. `pinToPixel` would do.
        ...(ctx.surface === 'ios-app' ? {} : { golden: await golden(m, world) })
      })
      await tap(m, 'Create Player')
      await m.assertVisible({ text: 'First name', timeout: 15000 })
      await ctx.checkpoint('team-create-player', {
        expect: [{ text: 'First name', timeout: 15000 }],
        golden: await golden(m, world)
      })
      // Read back and typed again on a miss: the iOS driver drops letters of
      // a whole string here, and the notice below names him in full.
      await typeIntoField(m, PLAYER_FORM.firstName, 'Walker')
      await typeIntoField(m, PLAYER_FORM.lastName, 'Buehler')
      await m.hideKeyboard()
      await tap(m, 'Player position P')
      // No settling after this tap: the notice stands five seconds.
      await m.tapOn({
        text: 'Create Player and Add Another',
        retryTapIfNoChange: false
      })
      // One tree answers for both the notice and the keyboard: a second read
      // could come after the notice has gone. Android's tree has no keyboard.
      const ios = ctx.surface === 'ios-app'
      const standsRight = (nodes: Node[]): void => {
        const toast = nodes.find(node => node.id === 'notice-toast')?.bounds
        const foot = (toast?.y ?? NaN) + (toast?.height ?? NaN)
        if (ios) {
          // The keyboard's frame: its `Keyboard` node is only the keys.
          const keyboard = nodes.find(node => node.id === 'inputView')?.bounds
          expect(keyboard, 'the keyboard is back').not.equals(undefined)
          expect(keyboard!.y - foot, 'its room over the keyboard').within(
            76,
            84
          )
        } else {
          // Its foot is 112 points above the keyboard: at 0.42 of the window
          // over a tall one, with a row of numbers and a toolbar. Behind the
          // keyboard it stands at about 0.87, and lifted twice at 0.25 or
          // less.
          const window = Math.max(
            ...nodes.map(node => node.bounds?.height ?? 0)
          )
          expect(foot / window, 'its place in the window').within(0.35, 0.6)
        }
      }
      // The notice goes long before this gives up: what was wrong while it
      // stood is what fails, not that it has gone since.
      let wrong: Error | undefined
      await eventually(async () => {
        const nodes = await nodesOn(m)
        const named = nodes.some(node =>
          (node.text ?? node.accessibilityText ?? '').includes(
            'Created Walker Buehler'
          )
        )
        if (!named && wrong != null) throw wrong
        expect(named, 'the notice names him').equals(true)
        try {
          standsRight(nodes)
        } catch (error) {
          wrong = error as Error
          throw error
        }
      }, 15000)
      if (!ios) {
        await eventually(async () => {
          expect(await keyboardShowing(m), 'the keyboard is back').equals(true)
        })
      }
      expect(
        (await labels(m)).some(node => node.label === 'Walker'),
        'the form starts again, empty'
      ).equals(false)
      await tap(m, 'Back')
      await m.scrollUntilVisible({ element: { text: 'Add Player' } })
      await tapAboveTabBar(m, 'Add Player')
      await tap(m, 'Search players')
      const caret =
        ctx.surface === 'ios-app' ? await caretSeen(m, APP_CARET) : 31
      await ctx.checkpoint('team-add-player-keyboard', {
        expect: [{ text: 'Search players' }],
        readBack: async () => {
          // The app theme's caret is the system's blue.
          expect(caret, 'caret pixels in the app blue').greaterThan(30)
        }
      })
      // Burnes plays for the Bears, who show him to this coach as Corbin B:
      // a surname the row hides finds nobody (`gather.ts`), so he is found
      // by the name shown, as Betts is in scoring.
      await typeIntoField(
        m,
        { id: 'search-field-input', name: 'Search players' },
        'Corbin'
      )
      await m.assertVisible({ text: 'Choose Corbin B', timeout: 15000 })
      await keyboardAwayForChoice(ctx, m)
      await tap(m, 'Choose Corbin B')
      await ctx.checkpoint('team-add-to-roster', {
        expect: [
          { text: 'Add to Roster' },
          { text: 'Add as Pool Player', absent: true }
        ],
        golden: await golden(m, world)
      })
      await tap(m, 'Add to Roster')
      // The toast stands five seconds and then fades out (`SuccessToast`),
      // and a checkpoint's invariants can take that long on a cloud phone:
      // its assertVisible found it faded, there but not visible (run
      // 2026-12-03 12:43). So it is read as it shows, and the checkpoint
      // reads what stays: Team Settings, back from the sheet.
      await m.assertVisible({
        text: '.*Added Corbin B to the roster.*',
        timeout: 15000
      })
      await ctx.checkpoint('team-added', {
        expect: [
          { text: 'Team Settings', timeout: 15000 },
          { text: 'Add to Roster', absent: true }
        ],
        readBack: async () => {
          await eventually(async () => {
            const roster = await falconsRoster(ctx, world)
            expect(roster).includes(world.ids.corbinBurnes)
            expect(roster).includes('Buehler')
          }, 15000)
        }
      })
    },

    'player-settings-save': async ctx => {
      const world = await ctx.fixture('existing-player')
      const { m, appId } = await signedInPhone(ctx, 'coach')
      await openFalcons(ctx, m, appId, world, 'Team')
      await m.scrollUntilVisible({ element: { text: 'Clayton K.*' } })
      await tapAboveTabBar(m, 'Clayton K.*')
      await settle(m, 3000)
      await tap(m, 'Player settings')
      await m.assertVisible({ text: 'Throws Right', timeout: 15000 })
      // The form at the same place every run, Throws under the pinned
      // section tabs with its label, and Save clear of the floating tab bar.
      const header = ['Back', 'Player sections', 'Teams']
      await pictureInPlace({
        pin: async () => {
          if (ctx.surface === 'ios-app')
            await pinToPixel(m, 'Throws Right', { header, drawnAt: 270 })
          else await pinUnderHeader(m, 'Throws Right', { header, gap: 0.06 })
        },
        compare: async () => {
          await ctx.checkpoint('player-settings', {
            expect: [{ text: 'Throws Right' }, { text: 'Save' }],
            golden: await golden(m, world)
          })
        },
        keep: async () => {
          await keepScreen(m, ctx.artifact('player-settings-out-of-place'))
        },
        rest: async placed => {
          // Out of its place, a row can lie under the floating tab bar.
          const press = placed ? tap : tapAboveTabBar
          await press(m, 'Throws Right')
          await tapAboveTabBar(m, 'Save')
          await ctx.checkpoint('player-settings-saved', {
            expect: [{ text: 'Saved.', timeout: 15000 }],
            readBack: async () => {
              const api = await apiAs(ctx, world.accounts.coach)
              await eventually(async () => {
                const player = (await api(
                  `/players/${world.ids.claytonKershaw}`
                )) as { throws?: string | null }
                expect(player.throws, 'Kershaw throws right').equals('right')
              }, 15000)
            }
          })
        }
      })
    },

    'guardian-rejects-add': async ctx => {
      const world = await ctx.fixture('existing-player')
      // The coach's add of Betts to the Falcons, which the guardian is told of.
      const coach = await apiAs(ctx, world.accounts.coach)
      await coach(`/teams/${world.ids.falcons}/roster-players`, {
        method: 'POST',
        body: { userId: world.ids.mookieBetts, jersey: '50', positions: [] }
      })
      expect(await falconsRoster(ctx, world), 'the add stands').includes(
        world.ids.mookieBetts
      )
      const { m, appId } = await signedInPhone(ctx, 'guardian')
      await home(m, appId)
      await navTab(m, 'home', ctx.surface)
      await tap(m, 'Account, .*')
      await tap(m, '^Notifications$')
      await m.assertVisible({ text: 'Reject .*', timeout: 15000 })
      await ctx.checkpoint('guardian-notice', {
        expect: [
          { text: 'Reject .*', timeout: 15000 },
          { text: `.*${teamName(world, 'falcons')}.*` },
          { text: 'You can reject this until .*' }
        ],
        // Its time stamp and the until line follow the run's clock, and
        // the until line's length with it: on an iPhone it wraps at some
        // hours and not others, which moves the buttons and the card's
        // edge, so the whole notice card is masked; the expect above reads
        // what it says.
        golden: withNoticeMasked(
          await golden(m, world, [SENT_AT, REJECT_UNTIL])
        )
      })
      await tap(m, 'Reject .*')
      await settle(m, 3000)
      await ctx.checkpoint('notice-decided', {
        expect: [{ text: 'Reject .*', absent: true }],
        readBack: async () => {
          await eventually(async () => {
            expect(
              await falconsRoster(ctx, world),
              'Betts is off the Falcons'
            ).not.includes(world.ids.mookieBetts)
          }, 15000)
        }
      })
    }
  }
})
