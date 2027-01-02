import { expect } from 'chai'

import type { HarnessContext } from '../../core/spec'
import { frames, frameTimes, recordScreen, videoSize } from '../../core/video'
import { longestMotion } from './stackMotionLogic'
import { type NavigationPhone, navigationPhone } from './stackPhone'

/**
 * The recorded scenarios of the `app-shell/navigation/stack-transitions-phone*`
 * specs. Kept apart from `stackPhone.ts` so the phone specs that do not
 * record (`scorer-history-phone`) reach no recording step.
 */

/**
 * Signs the reader in, then records `body` and reads the recording's
 * frames: some move in it is drawn over at least three frames running.
 */
export async function recorded(
  ctx: HarnessContext,
  name: string,
  body: (phone: NavigationPhone) => Promise<void>
): Promise<void> {
  const phone = await navigationPhone(ctx)
  phone.note(`${name}: start`)
  const { file } = await recordScreen(
    phone.m,
    ctx.runDir,
    `${phone.platform}-${name}`,
    async () => {
      await body(phone)
    }
  )
  const size = videoSize(file)
  const strips = await frames(file, { ...size, x: 0, y: 0 })
  const moving = longestMotion(strips, frameTimes(file))
  phone.note(`${name}: passed; ${strips.length} frames, longest move ${moving}`)
  expect(moving, `${name}: a move drawn over frames`).greaterThanOrEqual(3)
}
