import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { withPrivacyPhone } from '../../../rigs/people/namePrivacyApp'
import { rowName, rowNames } from '../../../rigs/people/namePrivacyLogic'

/**
 * Player name privacy in the phone app: the team's settings row reads
 * Default, its wheel spins by touch and Cancel keeps Default, Use stores the
 * stop it was spun to, and a flick carries it to the last stop (N1–N3,
 * N10); the value survives the app stopping (N4); the roster follows it,
 * long labels included, as a teammate reads it (N5, N8, N9); and Demo
 * Hawks' coach reads Alex Lee in full on the roster (N11).
 */

/** The phone in each app, any iPhone or Android phone, a simulator too. */
const PHONE = {
  'ios-app': {
    devices: [
      { role: 'phone', needs: ['ios-phone'], simulator: 'allowed' as const }
    ]
  },
  'android-app': {
    devices: [
      { role: 'phone', needs: ['android-phone'], simulator: 'allowed' as const }
    ]
  }
}

/** N1–N3 and N10: the row, the wheel, Cancel, Use, and a flick. */
async function wheel(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'admin', async app => {
    const { open, show, tap, spin, shot, choose, phone, paths } = app
    // N1: the row on a real phone.
    await open(paths.team, 'Player Name Privacy')
    await show('Default')
    await shot('settings-default', [{ text: 'Default' }])

    // N2: the wheel, spun by touch, and Cancel.
    await tap('Player Name Privacy.*')
    await show('Show players as')
    await shot('wheel', [{ text: 'Show players as' }])
    await tap('Cancel')
    await show('Default')

    // N3: spun to the fourth stop, one row at a time, and Use.
    await tap('Player Name Privacy.*')
    await show('Show players as')
    for (const stop of [1, 2, 3]) {
      await spin(stop)
      await shot(`wheel-stop-${stop}`, [{ text: 'Show players as' }])
    }
    await tap('Use')
    await show('First initial, last initial')
    await shot('settings-initials', [{ text: 'First initial, last initial' }])

    // N10: the wheel spun by a finger, not a tap. From First initial, last
    // name, a flick carries it to the last stop, and it snaps there.
    await choose('First initial, last initial', [2], 'First initial, last name')
    await open(paths.team, 'First initial, last name')
    await tap('Player Name Privacy.*')
    await show('Show players as')
    await phone.swipe({ start: '50%,50%', end: '50%,44%', duration: 500 })
    await new Promise(resolve => setTimeout(resolve, 1500))
    await shot('wheel-swiped', [{ text: 'Show players as' }])
    await tap('Use')
    await show('Full name')
  })
}

/** N4: the value set on the phone survives the app stopping. */
async function persists(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'admin', async app => {
    const { open, choose, phone, appId, paths, shot } = app
    await choose('Default', [1, 2, 3], 'First initial, last initial')
    await phone.stopApp({ appId })
    await phone.launchApp({ appId })
    await open(paths.team, 'First initial, last initial')
    await shot('settings-relaunched', [{ text: 'First initial, last initial' }])
  })
}

/**
 * N5: the public roster in the app follows First initial, last initial. It
 * is read by a teammate, who may read no full name: Demo Hawks'
 * administrator, who sets the format, reads every Hawk in full
 * (`mayViewFullNames`), so the public label never shows to him.
 */
async function roster(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'teammate', async app => {
    const { api, ids, open, texts, shot, paths } = app
    // Demo Hawks on First initial, last initial, as their administrator sets it.
    expect(
      (
        await api.put(
          `/groups/team/${ids.hawks}`,
          { playerNamePrivacy: 'initials' },
          'admin'
        )
      ).status
    ).equals(200)
    // Whole labels: "A L" is also inside "Alex L", and a cloud phone's
    // driver matched text by containment before maestro-d 3.4.7.
    await open(paths.roster, rowName('A L'))
    await shot('roster-initials', [
      { text: rowName('A L') },
      { text: rowName('Alex L'), absent: true },
      { text: rowName('Alex Lee'), absent: true }
    ])
    expect(rowNames(await texts())).not.includes('Alex L')
    expect(rowNames(await texts())).not.includes('Alex Lee')
  })
}

/**
 * N8 and N9: the long labels on the row, and the roster under each. The
 * administrator spins the wheel from First initial, last initial, where the
 * legacy pass's N3 left it (on Android the wheel's rows are tapped, and only
 * the rows beside the chosen one are drawn), to Full name and on to First
 * initial, last name. The roster under each is a teammate's, as in N5.
 */
async function longLabels(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'admin', async app => {
    const { api, ids, open, choose, shot, paths, as } = app
    const privacy = async (value: string): Promise<void> => {
      expect(
        (
          await api.put(
            `/groups/team/${ids.hawks}`,
            { playerNamePrivacy: value },
            'admin'
          )
        ).status
      ).equals(200)
    }
    await privacy('initials')
    await choose('First initial, last initial', [4], 'Full name')
    await shot('settings-full', [{ text: 'Full name' }])
    await choose('Full name', [3, 2], 'First initial, last name')
    await shot('settings-initial-last', [{ text: 'First initial, last name' }])
    await as('teammate')
    await privacy('full')
    await open(paths.roster, rowName('Alex Lee'))
    await shot('roster-full', [{ text: rowName('Alex Lee') }])
    await privacy('initialLast')
    await open(paths.roster, rowName('A Lee'))
    await shot('roster-initial-last', [{ text: rowName('A Lee') }])
  })
}

/**
 * N11: Demo Hawks' coach reads Alex Lee in full on the roster, while the
 * public label is First name, last initial (the world's Default).
 */
async function coachFull(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'coach', async app => {
    // A whole label: the roster's guardian row reads "Guardian of Alex Lee".
    await app.open(app.paths.roster, rowName('Alex Lee'))
    await app.shot('coach-roster', [{ text: rowName('Alex Lee') }])
  })
}

export default defineHarness({
  id: 'people/name-privacy/app',
  title:
    'The phone app sets player name privacy from its wheel, keeps it, and its roster follows it',
  kind: 'e2e',
  covers: [
    'src/app/screens/PlayerNamePrivacyRow.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/common/playerNamePrivacy.ts',
    'src/server/groups/playerNamePrivacy.ts',
    'src/server/teams/teamRoster.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: PHONE,
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'not-saved', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    wheel,
    persists,
    roster,
    'long-labels': longLabels,
    'coach-full': coachFull
  }
})
