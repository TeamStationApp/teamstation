import { keyboardShowing } from '../../../core/keyboard'
import { defineHarness } from '../../../core/spec'
import {
  center,
  type PhoneScorer,
  rotateNotice,
  tapInRosterSheet,
  tapInSheet,
  withPhoneScorer
} from '../../../rigs/scoring/phoneWebScorer'
import { backFromRosters } from '../../../rigs/scoring/rosterFooter'

/** Taps the text field labelled `label`. */
async function field(s: PhoneScorer, label: string): Promise<void> {
  const node = (await s.nodes()).find(
    n => n.type === 'TextField' && n.text === label
  )
  if (node?.bounds == null) throw new Error(`Missing input ${label}`)
  await s.touch(center(node.bounds))
}

/** Waits for Safari's keyboard to be up, or away. */
async function keyboard(s: PhoneScorer, up: boolean): Promise<void> {
  for (let read = 0; read < 10; read++) {
    if ((await keyboardShowing(s.m)) === up) return
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error(`The keyboard never ${up ? 'came up' : 'went away'}`)
}

/**
 * Setting players up from the scoring screen in Safari on an iPhone: the
 * player form focuses its first field, keeps the hands and positions chosen,
 * saves and resets for another, typing upright never asks for the phone to be
 * turned while turning it sideways does and puts the keyboard away with the
 * text kept, the new player is offered to the lineup
 * until the roster is cancelled, placeholder players are cancelled, added
 * one and then three at a time from the count wheel, the rosters save and
 * undo, and the sheet opens full screen in landscape.
 */
export default defineHarness({
  id: 'scoring/phone-web/player-setup',
  title:
    'Safari scoring creates players and placeholders from the roster, and saves and undoes the rosters',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-preview'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      // The field draws in 3D: a GPU, so a physical iPhone.
      devices: [
        { role: 'browser', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0.05,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'players-and-placeholders': async ctx => {
      await withPhoneScorer(ctx, async s => {
        const { m } = s
        await s.orient('portrait')
        await s.freshGame({ restart: true })
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await m.scrollUntilVisible({
          element: { text: '^Create Player$' },
          direction: 'DOWN'
        })
        await s.shot('before-create')
        await tapInRosterSheet(s, 'Create Player')
        await s.visible('^First Name$')
        await s.shot('player-form-focused')
        // Safari raises no keyboard for a field a script focused: touched.
        await field(s, 'First Name')
        await m.inputText('Alex')
        await field(s, 'Last Name')
        await m.inputText('Safari')
        await field(s, 'Jersey Number')
        await m.inputText('07')
        await m.hideKeyboard()
        await s.tap('Throws L')
        await s.tap('Bats S')
        await s.tap('Player position P')
        await m.scrollUntilVisible({
          element: { text: '^Player position DH$' },
          direction: 'DOWN'
        })
        await s.tap('Player position DH')
        await m.scrollUntilVisible({
          element: { text: '^Save and Create Another Player$' },
          direction: 'DOWN'
        })
        await s.shot('player-form-preferences')
        await s.tap('Save and Create Another Player')
        await s.visible('^First Name$')
        await s.shot('player-form-reset')
        // Upright, the keyboard leaves the page wider than tall: still no
        // request to turn the phone.
        await field(s, 'First Name')
        for (const key of 'Mookie') {
          await m.inputText(key)
          await new Promise(resolve => setTimeout(resolve, 150))
        }
        await keyboard(s, true)
        await s.shot('typed-upright')
        await s.absent('^Rotate to portrait')
        // Turned with the keyboard up, it goes away so the words can be read.
        await s.orient('landscape')
        await s.visible('^Rotate to portrait')
        await keyboard(s, false)
        await s.shot('typed-landscape')
        await s.orient('portrait')
        await s.absent('^Rotate to portrait')
        await s.shot('typed-upright-again')
        // Safari's tree gives no field's value: judged on the screen.
        await ctx.checkpoint(
          'typed-name-kept',
          {
            expect: [{ text: '^First Name$' }],
            compare: 'ai',
            prompt:
              'In the Create Player sheet, the First Name field reads Mookie, and the Last Name and Jersey Number fields are empty.'
          },
          s.m
        )
        await s.tap('Cancel')
        // Players join the lineup from the Lineup tab.
        await s.tap('Lineup')
        await m.scrollUntilVisible({
          element: { text: '^Add Alex S(afari)? to Lineup$' },
          direction: 'DOWN'
        })
        await s.visible('^Add Alex S(afari)? to Lineup$')
        await s.shot('added-player-roster')
        // Cancel drops the added player from the draft and stays; Back closes.
        await s.tap('Cancel')
        await backFromRosters(s.m)
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await s.tap('Lineup')
        // The app makes the player on the server as it is created, so
        // cancelling the roster sheet keeps him (as it keeps a cancelled
        // batch's placeholders; Paul to confirm, 2026-11-30).
        await s.visible('^Add Alex S(afari)? to Lineup$')
        await backFromRosters(s.m)
        // Placeholders come from the Roster's Create Player form; their
        // count sheet's Create closes the form, its Cancel may leave it open.
        // A tab tap that lands as the sheet slides in leaves it where it
        // was (it reopens on its last tab): tapped again until Create
        // Player shows.
        const toRoster = async (): Promise<void> => {
          for (let attempt = 1; attempt <= 3; attempt++) {
            // The segment, first in the tree: the Lineup tab's Roster
            // column is headed "Roster" too.
            await s.touch(center(await s.find(/^Roster$/)))
            for (let read = 0; read < 10; read++) {
              if ((await s.nodes()).some(n => n.text === 'Create Player'))
                return
              await new Promise(resolve => setTimeout(resolve, 300))
            }
          }
          throw new Error('The Roster tab never showed Create Player')
        }
        const placeholders = async (): Promise<void> => {
          await toRoster()
          await tapInRosterSheet(s, 'Create Player')
          // At the form's foot, under Safari's bar until scrolled up.
          await tapInSheet(s, 'Create Placeholder Player')
          await s.visible('^Number of placeholder players$')
        }
        // The form still sliding down is no form to cancel: that Cancel is
        // the roster's, which drops what was added.
        const closeForm = async (): Promise<void> => {
          await s.absent('^Number of placeholder players$')
          await m.waitForAnimationToEnd()
          if ((await s.nodes()).some(n => n.text === 'First Name'))
            await s.tap('Cancel')
        }
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await placeholders()
        const cancels = (await s.nodes()).filter(n => n.text === 'Cancel')
        const lastCancel = cancels[cancels.length - 1]?.bounds
        if (lastCancel == null) throw new Error('No Cancel on the count sheet')
        await s.touch(center(lastCancel))
        await s.absent('^Number of placeholder players$')
        await closeForm()
        await s.tap('Lineup')
        await s.absent('^Add (Owls|OWLS) A to Lineup$')
        await placeholders()
        await s.tap('Create')
        await closeForm()
        await s.tap('Lineup')
        await m.scrollUntilVisible({
          element: { text: '^Add (Owls|OWLS) A to Lineup$' },
          direction: 'DOWN'
        })
        await s.visible('^Add (Owls|OWLS) A to Lineup$')
        await placeholders()
        const wheel = await s.find(/^Number of placeholder players$/)
        await s.gesture(
          [
            { x: wheel.x + wheel.width / 2, y: wheel.y + wheel.height - 25 },
            // Quick: a slow press on the wheel's digits selects them instead.
            { x: wheel.x + wheel.width / 2, y: wheel.y + 25, duration: 300 }
          ],
          80
        )
        await s.shot('placeholder-wheel-scrolled')
        await s.tap('Player count 3')
        await s.tap('Create')
        await closeForm()
        await s.tap('Lineup')
        await m.scrollUntilVisible({
          element: { text: '^Add (Owls|OWLS) D to Lineup$' },
          direction: 'DOWN'
        })
        await ctx.checkpoint(
          'placeholder-batch-added',
          { expect: [{ text: '^Add (Owls|OWLS) D to Lineup$' }] },
          s.m
        )
        await s.shot('placeholder-batch-added')
        await s.tap('Save Rosters')
        await s.tap('Undo Set team roster')
        s.log(
          'PASS Safari player form, placeholder cancel, scrolling, repeat batch, save and undo'
        )
        // The rosters are portrait only too: sideways, the sheet asks to be
        // turned back, and is there again upright (Paul, 2026-12-01).
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await rotateNotice(s, 'full-screen-landscape')
        await backFromRosters(s.m)
        s.log(
          'PASS full-screen roster, focused player form, preferences, repeated entry and Cancel'
        )
      })
    }
  }
})
