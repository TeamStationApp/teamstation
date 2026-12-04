import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { controlOf } from '../../../rigs/people/namePrivacyApi'
import { withPrivacyPhone } from '../../../rigs/people/namePrivacyApp'
import {
  dictationPrompts,
  exchangesMentioning,
  micPoint,
  type UiNode
} from '../../../rigs/people/namePrivacyLogic'

/**
 * Dictation in the phone app tells the model a player's first name and last
 * initial whatever the screen draws (N7): with Demo Hawks on First initial,
 * last initial, the board draws A L, and the prompt the API sends the model
 * names Alex L., never A L. and never Lee. The mic turns on, which connects
 * the socket, and a held press sends what the model is told; the stack's
 * stand-in recogniser hears "Ball one." The prompt is read from the API's
 * journal (`dictation-prompt` lines). The stand-in recogniser keeps no
 * keyterms, so the names the recogniser is biased with are not read.
 */

const HEARD = 'Ball one.'

/**
 * Taps `target` when it comes on screen within `timeout`: the mic is found
 * by its id on one platform and its label on the other, and the system asks
 * whether the app may hear only the first time.
 */
async function tapIfShown(
  phone: any,
  target: Record<string, string>,
  timeout: number
): Promise<void> {
  const shown: boolean = await phone
    .assertVisible({ ...target, timeout })
    .then(() => true)
    .catch(() => false)
  if (shown) await phone.tapOn(target)
}

async function dictation(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx, 'script the recogniser and read the API log')
  if (control.apiLog == null)
    throw new BlockedError(
      "this stack's control has no API log, where the dictation prompt is read"
    )
  const apiLog = control.apiLog.bind(control)
  await withPrivacyPhone(ctx, 'admin', async app => {
    const { api, ids, open, shot, phone, platform, paths } = app
    const log = `native-${platform}.log`
    const note = (line: string): void => {
      appendFileSync(ctx.artifact(log), `${line}\n`)
    }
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
    await control.call('PUT', 'speech', { heard: HEARD })
    const since = Date.now()
    await open(paths.score, 'BUNT')
    await shot('scoring-initials', [{ text: 'BUNT' }])

    // The mic turns on, which connects the socket; the system asks once
    // whether the app may hear.
    for (const [target, timeout] of [
      [{ id: 'Dictation' }, 5000],
      [{ text: 'Dictation' }, 5000],
      [{ text: 'While using the app' }, 3000],
      [{ text: 'Allow' }, 2000]
    ] as const)
      await tapIfShown(phone, target, timeout)
    await new Promise(resolve => setTimeout(resolve, 4000))
    // A held press on the mic: a swipe that starts and ends on it.
    const button = micPoint((await phone.hierarchy()) as UiNode)
    await phone.swipe({
      start: `${button.x}%,${button.y}%`,
      end: `${button.x}%,${button.y}%`,
      duration: 2500
    })
    let told: string[] = []
    await eventually(async () => {
      told = exchangesMentioning(dictationPrompts(await apiLog(since)), 'Alex')
      expect(told, 'a dictation prompt naming Alex').not.deep.equals([])
    }, 30000)
    note(`$ prompt sent to the model\n${told.join('\n')}`)
    const sent = JSON.stringify(told)
    expect(sent).include('Alex L.')
    expect(sent).not.include('A L.')
    expect(sent).not.include('Lee')
    await shot('scoring-dictated', [{ text: 'BUNT' }])
    note('$ N7 The model is told Alex L. while the screen draws A L.')
  })
}

export default defineHarness({
  id: 'people/name-privacy/app-dictation',
  title:
    'Dictation in the phone app tells the model a player’s first name and last initial whatever the board draws',
  kind: 'e2e',
  covers: [
    'src/app/scoring/useDictation.ts',
    'src/app/scoring/dictationHook.ts',
    'src/server/dictation/**',
    'src/common/scoring/readerNames.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        {
          role: 'phone',
          needs: ['ios-phone', 'microphone', 'gpu'],
          simulator: 'never'
        }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'microphone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: ['dictation-model'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['api-500', 'socket-drop', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  quarantine: {
    reason:
      "never passed: no dictation prompt reaches the API after the held press on 'Push to talk' (iOS 26.5.2, Galaxy S23, Pixel 8)",
    since: '2026-12-04',
    scenarios: ['dictation']
  },
  scenarios: { dictation }
})
