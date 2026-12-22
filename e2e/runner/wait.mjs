// No physical device is free for a role and no simulator is allowed: wait
// up to config.deviceWaitMinutes for one, then block, naming the needs and
// the hubs asked.
import { describeNeed } from './capabilities.mjs'
import { Blocked } from './secrets.mjs'

/**
 * Asks `find` again every `pollMs` until it answers a device (the runner's
 * `find` leases it, so a device another holder takes first is only another
 * poll), or `minutes` pass. Answers what `find` answered; blocks with `no free physical <needs> (asked:
 * <hubs>)` at the end, followed by ` (<why>)` when `why` answers why the
 * matching devices are held (mesh.mjs unavailableReasons).
 */
export async function waitForDevice(
  find,
  needs,
  {
    minutes,
    pollMs = 15_000,
    clock = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    hubs = async () => [],
    also = '',
    why = async () => '',
    say = () => {}
  }
) {
  const until = clock() + minutes * 60_000
  let said = false
  for (;;) {
    const found = await find()
    if (found != null) return found
    if (clock() >= until) {
      const held = await why()
      throw new Blocked(
        `no free physical ${describeNeed(needs)} (asked: ${(await hubs()).join(', ')})${also}${held ? ` (${held})` : ''}`
      )
    }
    if (!said)
      say(
        `no free physical ${describeNeed(needs)} yet; waiting up to ${minutes} min`
      )
    said = true
    await sleep(pollMs)
  }
}
