import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  NARRATION_OFF,
  narrationOf,
  privacyApi
} from '../../../rigs/people/namePrivacyApi'

/**
 * Whatever the format, no surname goes to a model: with Demo Hawks on Full
 * name, Tess's roster read and board keep Alex to Alex L, and the announcer
 * says Alex L; on First initial, last initial it says A L (12). Who may read
 * the stored name still may: the scorekeeper reads Alex Lee's halves, a
 * signed-out reader may not (10). Dictation's names stay first name and
 * last initial, and only a reader admitted to the game holds them (11).
 * Every read is logged to the run's artifacts as a `$` line and its answer.
 */

const TESS_HEADER = 'x-teamstation-tess'

async function noSurnameToModel(ctx: HarnessContext): Promise<void> {
  const world: FixtureManifest = await ctx.fixture('name-privacy')
  const { ids } = world
  const api = privacyApi(ctx, world)
  /** Sets a team's public format, as its administrator does on its settings. */
  const setPublic = async (
    team: string,
    value: string,
    role: string
  ): Promise<number> =>
    (await api.put(`/groups/team/${team}`, { playerNamePrivacy: value }, role))
      .status
  /** The announcer's sentences, logged, or undefined on a stack without them. */
  const sentences = async (label: string): Promise<string | undefined> => {
    const said = await narrationOf(ctx, api, ids.game, 'scorekeeper')
    appendFileSync(
      ctx.artifact('spoken-names.log'),
      `$ narrations of $GAME  # ${label}\n${said ?? '(narration off)'}\n\n`
    )
    return said
  }
  let narrationOff = false

  // Demo Hawks on Full name, as their administrator sets it.
  expect(await setPublic(ids.hawks, 'full', 'admin')).equals(200)

  // 12. Whatever the format, no surname goes to a model.
  const spoken = 'spoken-names.log'
  const roster = `/teams/${ids.hawks}/roster`
  const curl = 'curl -s -H "authorization: Bearer $SCOREKEEPER"'
  const clamped = await api.logged(
    spoken,
    `${curl} -H "${TESS_HEADER}: 1" "$BASE/teams/$HAWKS/roster"`,
    roster,
    'scorekeeper',
    { [TESS_HEADER]: '1' }
  )
  expect(clamped.body).include('"shortName":"Alex L"')
  expect(clamped.body).not.include('Alex Lee')
  const open = await api.logged(
    spoken,
    `${curl} "$BASE/teams/$HAWKS/roster"`,
    roster,
    'scorekeeper'
  )
  expect(open.body).include('"shortName":"Alex Lee"')
  const board = await api.logged(
    spoken,
    `curl -s -H "${TESS_HEADER}: 1" "$BASE/scoreboard/$GAME"`,
    `/scoreboard/${ids.game}`,
    'scorekeeper',
    { [TESS_HEADER]: '1' }
  )
  expect(board.body).include('"batterName":""')
  const full = await sentences('Demo Hawks on Full name')
  if (full == null) narrationOff = true
  else {
    expect(full).include('Alex L')
    expect(full).not.include('Lee')
  }

  // 10. Who may read the stored name still may.
  expect(await setPublic(ids.hawks, 'initials', 'admin')).equals(200)
  const initials = await sentences('Demo Hawks on First initial, last initial')
  if (initials == null) narrationOff = true
  else {
    expect(initials).include('A L')
    expect(initials).not.include('Alex')
  }
  const reads = 'full-name-read.log'
  const nameRoute = `/players/${ids.alex}/name`
  expect(
    (
      await api.logged(
        reads,
        `${curl} "$BASE/players/$ALEX/name"`,
        nameRoute,
        'scorekeeper'
      )
    ).body
  ).include('Lee')
  const managed = await api.logged(
    reads,
    `${curl} "$BASE/teams/$HAWKS/roster?includeFullNames=true"`,
    `${roster}?includeFullNames=true`,
    'scorekeeper'
  )
  expect(managed.body).include('"lastName":"Lee"')
  // The scorekeeper may read him in full; the public label rides beside it.
  expect(managed.body).include('"shortName":"Alex Lee"')
  expect(managed.body).include('"compactName":"A L"')
  expect(
    (await api.logged(reads, 'curl -s "$BASE/players/$ALEX/name"', nameRoute))
      .body
  ).include('unauthorized')
  await api.logged(
    reads,
    'curl -s -H "authorization: Bearer $STRANGER" "$BASE/players/$ALEX/name"',
    nameRoute,
    'stranger'
  )

  // 11. Dictation stays first name and last initial.
  await setPublic(ids.eagles, 'initials', 'rivalAdmin')
  const model = 'model-name.log'
  const events = `/games/${ids.game}/events`
  const scorer = await api.logged(
    model,
    `${curl} "$BASE/games/$GAME/events"`,
    events,
    'scorekeeper'
  )
  expect(scorer.body).include('"modelNames"')
  expect(scorer.body).include('Riley C.')
  const teammate = await api.logged(
    model,
    'curl -s -H "authorization: Bearer $TEAMMATE" "$BASE/games/$GAME/events"',
    events,
    'teammate'
  )
  // The teammate is answered the events (develop aa70c77db puts the
  // attributed scoring updates beside the plays), never a refusal.
  expect(JSON.parse(teammate.body))
    .to.have.property('plays')
    .that.is.an('array')
  expect(teammate.body).not.include('modelNames')
  expect(teammate.body).not.include('firstName')
  expect(teammate.body).not.include('lastName')
  expect(teammate.body).not.include('Chen')
  expect(teammate.body).not.include('Riley')
  expect(
    (await api.logged(model, 'curl -s "$BASE/games/$GAME/events"', events)).body
  ).include('unauthorized')

  // Last, so every check above has run on a stack without speech.
  if (narrationOff) throw new BlockedError(NARRATION_OFF)
}

export default defineHarness({
  id: 'people/name-privacy/model-names',
  title:
    'No surname goes to a model, whatever the format, while who may read the stored name still may',
  kind: 'e2e',
  covers: [
    'src/server/users/nameBook.ts',
    'src/server/users/readerNames.ts',
    'src/server/middleware/withAuth.ts',
    'src/server/routes/scoreboard.ts',
    'src/server/routes/events.ts',
    'src/server/routes/users.ts',
    'src/server/replay/narrationAudio.ts',
    'src/common/scoring/readerNames.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  // The announcer speaks only with a speech key: its narration is read back.
  services: ['real-dictation'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'no-surname-to-model': noSurnameToModel }
})
