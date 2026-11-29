import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiGet,
  bodyText,
  BROWSER_CHAT_SPEC,
  chatWorld,
  codeOn,
  type Device,
  go,
  press,
  until,
  waitForText,
  withDevices
} from './browserChat'

/**
 * Parent B opens Chat devices in a first browser, which enrols. A second
 * browser signed in as B opens it too and asks to be linked; both show the
 * same six digits, and the first approves. Then both list the same two
 * devices, and both sessions hold the same identity key.
 */
async function secondDeviceLinks(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'linking', async devices => {
    const first = await devices.device('B', 1)
    await go(devices, first, '/chat/devices')
    await waitForText(first, 'YOUR DEVICES')
    await waitForText(first, '(this device)')
    const enrolled = await apiGet(first, '/chat/me/keys')
    assert.equal(enrolled.status, 200)
    assert.equal(enrolled.body.linked, true)
    await devices.shot(first, 'e5-1-b1-enrolled')

    const second = await devices.device('B', 2)
    await go(devices, second, '/chat/devices')
    await waitForText(second, 'Link this device')
    const shown = await codeOn(second, 'Six-digit code ')
    await devices.shot(second, 'e5-2-b2-code')

    const asked = await codeOn(first, 'Code ')
    assert.equal(asked, shown)
    await devices.shot(first, 'e5-3-b1-request')
    const pending = await apiGet(first, '/chat/links')
    assert.equal(pending.body.length, 1)
    await press(first, `Approve ${String(pending.body[0].newDevice.name)}`)

    await waitForText(second, 'YOUR DEVICES')
    for (const page of [first, second]) {
      await until(
        'both devices linked on the screen',
        async () => (await bodyText(page)).split('· Linked').length - 1 === 2
      )
    }
    await devices.shot(first, 'e5-4-b1-devices')
    await devices.shot(second, 'e5-5-b2-devices')

    const linked = async (device: Device): Promise<string[]> =>
      (
        (await apiGet(device, '/chat/devices')).body as Array<{
          id: string
          linked: boolean
          revokedAt: string | null
        }>
      )
        .filter(row => row.revokedAt == null && row.linked)
        .map(row => row.id)
        .sort()
    const listedFirst = await linked(first)
    assert.equal(listedFirst.length, 2)
    assert.deepEqual(await linked(second), listedFirst)

    const keysFirst = (await apiGet(first, '/chat/me/keys')).body
    const keysSecond = (await apiGet(second, '/chat/me/keys')).body
    assert.equal(keysFirst.linked, true)
    assert.equal(keysSecond.linked, true)
    assert.notEqual(keysFirst.deviceId, keysSecond.deviceId)
    assert.equal(keysSecond.identity.publicKey, keysFirst.identity.publicKey)
    writeFileSync(
      ctx.artifact('linking.txt'),
      `six digits: B-1 ${asked}, B-2 ${shown}\n` +
        `identity key on both: ${String(keysFirst.identity.publicKey)}\n`
    )
    await ctx.checkpoint(
      'both-devices-linked',
      { expect: [{ text: 'YOUR DEVICES' }] },
      second.m
    )
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/device-linking',
  title:
    'A second browser of one person links to the first by matching six digits and holds the same identity',
  covers: [
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/engine/links.ts',
    'src/server/chat/keys.ts',
    'src/server/routes/chatKeys.ts'
  ],
  minutes: 4,
  scenarios: { 'second-device-links-by-six-digits': secondDeviceLinks }
})
