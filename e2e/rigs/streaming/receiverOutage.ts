import { BlockedError } from '../../core/result'
import { drop, type ShapedDevice, whileShaped } from '../platform/phoneNetwork'
import { medianMs, type TargetedSession, type Watcher } from './targeted'
import {
  describeLook,
  MIN,
  moments,
  pausable,
  type TargetedScenario,
  THREE,
  untilMoving
} from './targetedScenarios'

/**
 * S07–S09: a watcher's own network out for three minutes, through Mason's
 * shaping of the phone that watcher is leased on (`phoneNetwork.ts`). This
 * is the one streaming module that shapes a link, so the one spec that
 * imports it, receiver-outage, is the one that declares `network-shaping`.
 * A phone Mason cannot shape makes the scenario Blocked
 * `mason-gap:network-shaping`, the helper's own reason.
 */

/** How long each outage lasts. */
export const OUTAGE_MS = 3 * MIN

const EXPECTED = 'a three-minute network outage on this watcher'

/**
 * Drops the watcher's link, waits out the outage and clears it, in a
 * `finally`, also when the wait throws. A phone Mason cannot shape is
 * recorded as that watcher's blocked step, then blocks the scenario.
 */
async function outage(
  session: TargetedSession,
  watcher: Watcher,
  m: ShapedDevice
): Promise<void> {
  try {
    await whileShaped(m, async () => {
      await drop(m)
      await session.sleep(OUTAGE_MS)
    })
  } catch (error) {
    if (error instanceof BlockedError) {
      await session.record.step(
        watcher,
        'receiver-outage',
        EXPECTED,
        error.message,
        'blocked'
      )
    }
    throw error
  }
}

export const receiverOutage: TargetedScenario = {
  setup: { synthetic: THREE, watchers: ['iphone', 'android', 'ipad'] },
  run: async session => {
    for (const watcher of session.watchers) {
      const m = watcher.device as ShapedDevice | undefined
      if (m == null) {
        await session.record.step(
          watcher,
          'receiver-outage',
          EXPECTED,
          `${watcher.role} is not a device leased through Mason, whose link Mason shapes`,
          'blocked'
        )
        continue
      }
      await outage(session, watcher, m)
      const back = await untilMoving(session, watcher, 30_000)
      await session.record.check(
        watcher,
        'receiver-outage-playing',
        'within 30 s of the network returning, every tile moves',
        describeLook(back.value),
        back.ok
      )
      if (!pausable(watcher)) continue
      await session.seekTo(watcher, session.now() - MIN)
      await watcher.surface.togglePause!()
      const held = medianMs(moments((await session.look(watcher)).tiles ?? []))
      await outage(session, watcher, m)
      const after = await session.look(watcher)
      const still = medianMs(moments(after.tiles ?? []))
      await session.record.check(
        watcher,
        'receiver-outage-paused',
        'paused and rewound before the outage, it is still paused at the same moment ± 2 s after it',
        `held ${held == null ? 'unread' : new Date(held).toISOString().slice(11, 23)}; ${describeLook(after)}`,
        held != null &&
          still != null &&
          Math.abs(still - held) <= 2000 &&
          (after.tiles ?? []).every(t => t.advancing !== true)
      )
      await watcher.surface.togglePause!()
      const resumed = await untilMoving(session, watcher, 30_000)
      await session.record.check(
        watcher,
        'receiver-outage-resumed',
        'played again, it moves on from where it was held',
        describeLook(resumed.value),
        resumed.ok
      )
    }
  }
}
