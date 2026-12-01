import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { withPrivacyPhone } from '../../../rigs/people/namePrivacyApp'

/**
 * The scoring screen in the phone app keeps the public label: Demo Hawks'
 * scorekeeper, who may read Alex Lee in full, walks him, and on first the
 * diamond names him Alex L, with Alex Lee nowhere on the screen (N11). The
 * legacy pass walked him as the team's coach, but a coach may not score
 * (`canScore` is the scorekeeper's, `IMPLIED_ROLES.coach` is empty): the
 * server refuses the first ball and the screen goes read-only. The
 * scorekeeper is who walks him in the web's `name-privacy/diamond` too.
 * Its board, drawn in pixels, is then shown under First initial, last
 * initial, Full name and First initial, last name (N6, N8, N9), each a
 * checkpoint of the screen. The field is drawn in 3D, so the phone needs a
 * GPU and is never a simulator.
 */

/** Each public format the board is shown under, and the checkpoint it makes. */
const BOARDS = [
  ['initials', 'scoring-initials'],
  ['full', 'scoring-full'],
  ['initialLast', 'scoring-initial-last']
] as const

async function scoringLabel(ctx: HarnessContext): Promise<void> {
  await withPrivacyPhone(ctx, 'scorekeeper', async app => {
    const { api, ids, open, show, pitch, texts, shot, phone, paths } = app
    // Alex bats: walked, he stands on first, where the field names him. The
    // world's one pitch was a ball, so three more walk him. Each taps the
    // Ball button itself (`pitch`): Undo's button repeats "Ball", and a text
    // tap on a cloud phone lands there and takes a ball back.
    await open(paths.score, 'BUNT')
    for (let ball = 0; ball < 3; ball++) {
      await pitch('Ball')
      await phone.waitForAnimationToEnd()
    }
    // Whole labels, as the legacy pass's drivers matched them: the deck's
    // play caption ("Alex Lee walks") is the scorekeeper's own, who may read
    // him in full, and is not the diamond. maestro-d's cloud Android driver
    // matched text by containment before 3.4.7, so an unanchored "Alex Lee"
    // found the caption, and "Alex L" would have passed on it too.
    await show('^Alex L$')
    await phone.assertNotVisible({ text: '^Alex Lee$', timeout: 5000 })
    expect(await texts()).not.includes('Alex Lee')
    await shot('overlay', [
      { text: '^Alex L$' },
      { text: '^Alex Lee$', absent: true }
    ])

    // The board under each format, as Demo Hawks' administrator sets it.
    for (const [value, id] of BOARDS) {
      expect(
        (
          await api.put(
            `/groups/team/${ids.hawks}`,
            { playerNamePrivacy: value },
            'admin'
          )
        ).status
      ).equals(200)
      await open(paths.score, 'BUNT')
      await new Promise(resolve => setTimeout(resolve, 3000))
      await shot(id, [{ text: 'BUNT' }])
    }
  })
}

export default defineHarness({
  id: 'people/name-privacy/app-scoring',
  title:
    'The phone app’s scoring diamond keeps the public label for a player its reader may read in full',
  kind: 'e2e',
  covers: [
    'src/app/scoring/**',
    'src/common/scoring/readerNames.ts',
    'src/server/users/readerNames.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: {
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
  minutes: 5,
  guards: [],
  faults: ['api-500', 'socket-drop', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'scoring-label': scoringLabel }
})
