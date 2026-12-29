import { expect } from 'chai'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { defineHarness } from '../../../core/spec'
import {
  appOf,
  type Box,
  boxOf,
  flatten,
  measure,
  type Node,
  platformOf,
  typeKeys
} from '../../../rigs/app/keyboardDock'
import { navTabId } from '../../../rigs/app/navTab'
import { pointAtStack } from '../../../rigs/app/pointAtStack'

/**
 * The conversation's composer, where it rests: its field with the border.
 * The text box inside is one plain colour, which the header's also matches.
 */
async function composerBox(device: any): Promise<Box> {
  const nodes = flatten((await device.hierarchy()) as Node)
  const box =
    boxOf(nodes.find(node => node.id === 'chat-composer-field')) ??
    boxOf(nodes.find(node => node.id === 'chat-composer'))
  if (box == null) throw new Error('the composer is not on screen')
  return box
}

/**
 * The composer and the keyboard, read from one tree, once the composer sits
 * above the keyboard or 5 s have passed: the composer rises with the
 * keyboard's frames, so one read taken mid-rise can find it still below.
 * `above` is null when no keyboard is on screen.
 */
async function composerOverKeyboard(device: any): Promise<{
  composer: Box | undefined
  keyboard: Box | undefined
  above: boolean | null
}> {
  const until = Date.now() + 5000
  for (;;) {
    const nodes = flatten((await device.hierarchy()) as Node)
    const composer = boxOf(nodes.find(node => node.id === 'chat-composer'))
    const keyboard = boxOf(nodes.find(node => node.type === 'Keyboard'))
    // A keyboard is wider than it is tall; one that is not says nothing.
    const above =
      composer == null || keyboard == null || keyboard.width < keyboard.height
        ? null
        : composer.y + composer.height <= keyboard.y
    if (above !== false || Date.now() > until)
      return { composer, keyboard, above }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

/**
 * A conversation's composer still rides the keyboard on a phone now that
 * Search shares its hold on Android's keyboard controller. Signs in as the
 * `messaging` world's sender, who has a conversation, and clears the app's
 * state before and after, leaving the phone signed out; a clear forgets
 * the stack, so the app is pointed back at it after. Motion is read from
 * maestro-d's recording of the screen, from the composer's place at rest.
 */
export default defineHarness({
  id: 'app-shell/chat/composer-keyboard',
  title: 'A conversation’s composer rides the keyboard on a phone',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatHistoryList.native.tsx',
    'src/app/chat/ComposerLift.native.tsx',
    'src/app/chat/composerLiftModel.ts',
    'src/app/chat/drawerEnd.native.ts',
    'src/app/chat/composerRide.native.ts',
    'src/app/chat/NativeComposerRide.ts',
    'android/app/src/main/java/app/teamstation/app/chat/ComposerRides.kt',
    'android/app/src/main/java/app/teamstation/app/chat/ComposerRideModule.kt',
    'src/app/components/keyboardControllerOwner.native.ts'
  ],
  stack: 'isolated',
  fixtures: ['messaging'],
  exclusive: false,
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'rides-keyboard': async ctx => {
      // The sender's direct conversation with the observer: the one the
      // fixture made, never whichever conversation lists first.
      const world = await ctx.fixture('messaging')
      const ios = platformOf(ctx) === 'ios'
      const appId = appOf(ctx)
      const device = await ctx.attach('phone', {
        platform: platformOf(ctx),
        appId
      })
      await device.launchApp({ appId, stopApp: true, clearState: true })
      await pointAtStack(device, ctx.stack.origin, appId)
      await ctx.signIn('sender', device)
      await device.tapOn({ id: navTabId('chat') })
      const row = `chat-conversation-${world.ids.conversation}`
      await device.assertVisible({ id: row, timeout: 60000 })
      // The notification ask comes up a few seconds after the list draws and
      // takes a tap meant for the row: answer it first.
      await dismissNotificationAskOn(device)
      await device.tapOn({ id: row })
      // On iOS the conversation renders its composer a beat after the tap;
      // measuring before then finds no composer at rest.
      if (ios)
        await device.assertVisible({ id: 'chat-composer', timeout: 20000 })
      let read: Awaited<ReturnType<typeof composerOverKeyboard>> | undefined
      const motion = await measure(
        ctx,
        device,
        'composer',
        async () => {
          await device.tapOn({ id: 'chat-composer' })
          await typeKeys(device, ios, 'keyboard')
          read = await composerOverKeyboard(device)
          await device.eraseText({ characters: 8 })
          // On an iPhone Mason's hideKeyboard presses Return, which only adds a
          // line to this field: a tap on the messages closes the keyboard.
          const box = ios ? await composerBox(device) : undefined
          if (box == null) await device.hideKeyboard()
          else
            await device.tapOnPoint({
              point: `${Math.round(box.x + 8)},${Math.round(box.y - 80)}`,
              retryTapIfNoChange: false
            })
        },
        composerBox,
        // Not by the strongest edge, which on an iPhone is the keyboard's own.
        true
      )
      await ctx.checkpoint('composer-over-keyboard', {
        expect: [{ id: 'chat-composer' }],
        readBack: async () => {
          expect(read?.composer, 'the composer is on screen').not.equals(
            undefined
          )
          if (read?.above != null)
            expect(
              read.above,
              `the composer rides above the keyboard (composer ${JSON.stringify(read.composer)}, keyboard ${JSON.stringify(read.keyboard)})`
            ).equals(true)
          if (motion != null) {
            expect(motion.up, 'it rose through the keyboard’s frames').equals(
              true
            )
            expect(motion.down, 'and came down through them').equals(true)
          }
        }
      })
      // Signed out again, as the other phone scenarios expect. Only after a
      // pass: a failure leaves the screen as it was for the runner's capture,
      // and the next run clears the app's state before it starts.
      await device.launchApp({ appId, stopApp: true, clearState: true })
    }
  }
})
