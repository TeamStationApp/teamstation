import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  type Bounds,
  scaleOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  openPath,
  openPhone,
  settled,
  tapAt,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { NOTICE_ROW } from '../../../rigs/app-shell/notificationsPhone'

/** What the app says of the fault server's 500: one line on every phone. */
const SHORT = 'The server answered 500'
/** The server's own refusal, too long for one line of a phone. */
const LONG = 'Only a node administrator can change another node administrator'

/**
 * On a phone, an open error whose words change for longer ones shows all of
 * them: on the list and on one notice, an answer is refused in one line, in
 * two, and in one again, and the Retry stands below the words each time. A
 * browser bounds no text by its container's height, so only a phone can cut
 * them off. How the height eases is judged from the recording, `error-words`;
 * in a browser every frame is measured by
 * `app-shell/notifications/inbox-motion#error-words`.
 */
async function longerRefusal(ctx: HarnessContext): Promise<void> {
  const { control } = ctx.stack
  if (control == null)
    throw new BlockedError('needs a stack whose fault server can be set')
  const world = await ctx.fixture('pending-history')
  const [asked] = world.ids.pagedActive.split(',')
  // Who sent the invitations is a node administrator, whom no team's
  // administrator may add: the server refuses every Accept, in `LONG`.
  await control.sql('update users set is_admin = true where id = $1', [
    world.accounts.sender.userId
  ])
  const phone = await openPhone(ctx)
  const { m } = phone
  await ctx.signIn('paged', m)
  await m.assertVisible({ text: 'Account, .*', timeout: 60000 })

  const highest = (
    nodes: ViewNode[],
    is: (node: ViewNode) => boolean,
    what: string
  ): Bounds => {
    const [first] = nodes
      .flatMap(node => (is(node) && node.bounds != null ? [node.bounds] : []))
      .sort((a, b) => a.y - b.y)
    expect(first, what).not.equals(undefined)
    return first
  }
  const refusals = async (
    accept: (node: ViewNode) => boolean,
    retry: string
  ): Promise<void> => {
    /** Presses Accept, and answers how high, in points, `words` are drawn. */
    const refused = async (words: string): Promise<number> => {
      await tapAt(m, highest(await settled(m), accept, 'Accept'))
      await visible(m, words)
      const nodes = await settled(m)
      const said = highest(nodes, node => node.text === words, words)
      const below = highest(nodes, node => node.text === retry, retry)
      expect(below.y, `${retry}, below the words`).least(said.y + said.height)
      return said.height / scaleOf(nodes)
    }
    const failing = async (): Promise<number> => {
      await control.setFault('api-500')
      try {
        return await refused(SHORT)
      } finally {
        await control.setFault(null)
      }
    }
    const line = await failing()
    expect(await refused(LONG), 'both lines of the longer words').least(
      line * 1.8
    )
    expect(await failing(), 'one line again').closeTo(line, 1)
  }

  await recordScreen(m, ctx.runDir, 'error-words', async () => {
    await openPath(phone, 'notifications')
    await m.assertVisible({ id: `${NOTICE_ROW}.*`, timeout: 30000 })
    // Before the first refusal: a checkpoint fails for any 500 of the run, and
    // the refusals below are this scenario's own.
    await ctx.checkpoint('before-a-refusal', {
      expect: [{ id: 'notification-accept' }]
    })
    await refusals(
      node => node.id === 'notification-accept',
      'Retry notifications'
    )
    await openPath(phone, `notifications/${asked}`)
    await visible(m, 'Accept invitation', 30000)
    await refusals(
      node => node.text === 'Accept invitation',
      'Retry invitation'
    )
  })
}

export default defineHarness({
  id: 'app-shell/notifications/error-words-phone',
  title: 'On a phone, an error that changes for a longer one shows all of it',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/components/Expanding.tsx'
  ],
  // It breaks every answer of the stack for a moment.
  stack: 'isolated',
  fixtures: ['pending-history'],
  exclusive: true,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  // The scenario sets and clears `api-500` itself, as setup.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'longer-refusal': longerRefusal }
})
