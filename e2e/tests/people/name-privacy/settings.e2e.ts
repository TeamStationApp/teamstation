import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { anywhere, wheelLabels } from '../../../rigs/people/namePrivacyLogic'
import {
  type PrivacyWeb,
  withPrivacyWeb
} from '../../../rigs/people/namePrivacyWeb'

/** Reads Demo Hawks' roster back as a teammate: Alex's public label is `label`. */
function publicLabel(web: PrivacyWeb, label: string): () => Promise<void> {
  return async () => {
    const answer = await web.api.get(
      `/teams/${web.ids.hawks}/roster`,
      'teammate'
    )
    expect(answer.status).equals(200)
    expect(answer.body).include(`"shortName":"${label}"`)
  }
}

/**
 * An administrator sets player name privacy from the wheel on each level's
 * settings, and the public names follow it: a league on Default has nothing
 * to inherit from, the wheel has five stops and Cancel stores nothing, and a
 * coach has no row (1, 2, 9). A league's value reaches its teams, a
 * managing division replaces it, the stricter of two managing divisions wins, a
 * division the team only competes in changes nothing, and the team's own
 * value replaces everything above it (3–8), as a teammate, who may read no
 * full name, sees on the roster and the player's page.
 */

/** 1, 2 and 9: Default on the league, the wheel and Cancel, and no row for a coach. */
async function wheel(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { league, team } = web.routes
    const admin = await web.as('admin')
    const { m } = admin.session

    // 1. A league on Default has nothing to inherit from.
    await admin.open(league, 'Player Name Privacy')
    await admin.contains('First name, last initial')
    await admin.absent('inherited from')
    await admin.shot('settings-league', [
      { text: anywhere('Player Name Privacy') },
      { text: anywhere('inherited from'), absent: true }
    ])

    // 2. The wheel, and Cancel changes nothing.
    await m.tapOn({ css: '[aria-label^="Player Name Privacy, Default"]' })
    await admin.contains('Show players as')
    await admin.shot('settings-wheel', [{ text: 'Show players as' }])
    await m.tapOn({ css: '[data-testid="player-name-privacy-4"]' })
    await admin.shot('settings-wheel-end', [{ text: 'Show players as' }])
    for (const stop of wheelLabels()) await admin.contains(stop)
    await admin.tap('Cancel')
    await admin.reload()
    await admin.contains('Player Name Privacy')
    await admin.contains('Default')
    // Cancel stored nothing: Demo Hawks still read by the built-in format.
    await ctx.checkpoint(
      'settings-cancelled',
      {
        expect: [
          { text: anywhere('Player Name Privacy') },
          { text: anywhere('Default') }
        ],
        readBack: publicLabel(web, 'Alex L')
      },
      m
    )

    // 9. A coach has no control.
    const coach = await web.as('coach')
    await coach.open(team, 'administrator')
    await coach.absent('Player Name Privacy')
    await coach.shot('coach-settings', [
      { text: anywhere('Player Name Privacy'), absent: true }
    ])
  })
}

/** 3–8: each level's value, and which one a team's public names follow. */
async function inheritance(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { league, spring, fall, competing, team, roster, player } = web.routes
    const admin = await web.as('admin')
    const teammate = await web.as('teammate')

    // 3. Full name on the league.
    await admin.setOn(league, 'Default', 4, 'Full name')
    await admin.reload()
    await admin.contains('Full name')
    await admin.absent('inherited from')
    await admin.shot('settings-league-explicit', [
      { text: anywhere('Full name') },
      { text: anywhere('inherited from'), absent: true }
    ])

    // 4. The team inherits it.
    await admin.open(team, 'Full name, inherited from Lakeshore')

    // 5. A managing division replaces the league.
    await admin.open(spring, 'Full name, inherited from Lakeshore')
    await admin.setOn(spring, 'Default', 1, 'First name, last initial')
    await admin.open(team, 'First name, last initial, inherited from Spring')
    await teammate.open(roster, 'Alex L')

    // 6. The more restrictive of two managing divisions wins.
    await admin.setOn(fall, 'Default', 3, 'First initial, last initial')
    await admin.setOn(spring, 'First name, last initial', 4, 'Full name')
    await admin.open(team, 'First initial, last initial, inherited from Fall')
    await admin.shot('settings-team', [
      { text: anywhere('First initial, last initial, inherited from Fall') }
    ])
    await teammate.open(roster, 'A L')
    await ctx.checkpoint(
      'roster-initials',
      {
        expect: [{ text: anywhere('A L') }],
        readBack: publicLabel(web, 'A L')
      },
      teammate.session.m
    )
    await teammate.open(player, 'A L')
    await teammate.shot('player-page-initials', [{ text: anywhere('A L') }])
    await web.publicNames('Demo Hawks inherits First initial, last initial')

    // 7. A division the team only competes in changes nothing.
    const rival = await web.as('rivalAdmin')
    await rival.setOn(competing, 'Default', 4, 'Full name')
    await admin.open(team, 'First initial, last initial, inherited from Fall')
    await admin.shot('settings-team-competing', [
      { text: anywhere('First initial, last initial, inherited from Fall') }
    ])

    // 8. The team's own value replaces everything above it.
    await admin.open(team, 'Player Name Privacy')
    await admin.choose('Default', 4)
    await admin.contains('Full name')
    await teammate.open(roster, 'Alex Lee')
    await ctx.checkpoint(
      'roster-full',
      {
        expect: [{ text: anywhere('Alex Lee') }],
        readBack: publicLabel(web, 'Alex Lee')
      },
      teammate.session.m
    )
    await web.publicNames('Demo Hawks set to Full name')
  })
}

export default defineHarness({
  id: 'people/name-privacy/settings',
  title:
    'Player name privacy is set from a wheel on each level’s settings, and a team follows the right level',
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
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: { wheel, inheritance }
})
