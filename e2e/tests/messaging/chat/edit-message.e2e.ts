import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { MessageView } from '../../../../src/app/chat/engine/apply'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { MaestroDevice } from '../../../core/maestro'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  datedCaption,
  fixtureFor,
  providerFor,
  scriptPreviewPages
} from '../../../rigs/chat/messageLinkFixture'
import {
  chatLinkUi,
  clearChatComposer,
  readChatComposer,
  revealChatTarget
} from '../../../rigs/chat/messageLinkUi'
import { flattenPublicHierarchy, until } from '../../../rigs/chat2Maestro'
import { withReader } from '../../../rigs/readerSession'

/** Waits until maestro-d reports the soft keyboard on screen. */
async function keyboardShown(
  m: MaestroDevice,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const answer = (await m.keyboardVisible()) as {
      visible?: boolean
      data?: { visible?: boolean }
    }
    if ((answer.data?.visible ?? answer.visible) === true) return true
    if (Date.now() >= deadline) return false
    await delay(100)
  }
}

async function edit(ctx: HarnessContext): Promise<void> {
  const f = await fixtureFor(ctx)
  // The page the edited caption links to, whose title its preview carries.
  const previewPage = await scriptPreviewPages(ctx)
  let author = await providerFor(f, f.observer)
  try {
    const peer = await providerFor(f, f.sender)
    try {
      const platform =
        ctx.surface === 'web-chromium'
          ? 'web'
          : ctx.surface === 'ios-app'
            ? 'ios'
            : 'android'
      const room = f.conversationId
      const tag = randomUUID().slice(0, 8)
      let oldest: string | undefined
      if (platform === 'web') {
        // The browser checks that loading an earlier page keeps the focused
        // draft, so the room holds more than a page (the engine's 100) before
        // this run's own messages, which then all sit on the newest page.
        const held = (await peer.engine.open(room)).messages
        oldest = held[0]?.id
        for (let i = held.length; i <= 100; i++) {
          const note = await peer.engine.sendText(
            room,
            'Earlier note ' + i + ' ' + tag
          )
          oldest ??= note?.id
        }
      }
      // A two-file caption of the author's, moved a week back by its world.
      await datedCaption(ctx, f, author, 'Practice handouts ' + tag)
      assert(
        f.datedCaptionId != null,
        'Seed a dated two-file caption for this synthetic author'
      )
      // The world moves the caption's server time, which an engine that sent
      // it does not see: the author starts again from the server's history,
      // and the device under test links only after the move.
      author.engine.stop()
      author = await providerFor(f, f.observer)
      const linked = await chatLinkUi(ctx, f, author, platform, {
        observeNetwork: true
      })
      const { m, enter } = linked
      const web = linked.web == null ? undefined : withReader(linked.web)
      const original = (await author.engine.open(room)).messages.find(
        message => message.id === f.datedCaptionId
      )
      assert(
        original?.mine === true &&
          original.status === 'ok' &&
          original.attachments.length === 2
      )
      assert(
        Date.parse(original.sentAt) <= Date.now() - 7 * 24 * 60 * 60 * 1000,
        'The selected original must be at least a week old'
      )
      const originalCaption =
        original.body === '' ? 'Practice handouts ' + tag : original.body
      // A previous run may have cleared this fixture’s caption.
      if (original.body === '')
        await author.engine.edit(room, original.id, originalCaption)
      const digests = await Promise.all(
        original.attachments.map(async attachment =>
          createHash('sha256')
            .update(await author.engine.openAttachment(attachment))
            .digest('hex')
        )
      )
      const newest = await author.engine.sendText(
        room,
        'Thursday practice ' + tag
      )
      assert(newest?.mine === true)
      const incoming = await peer.engine.sendText(
        room,
        'See you at practice ' + tag
      )
      assert(incoming != null)
      await enter()
      if (web != null) {
        await dismissNotificationAskOn({
          assertVisible: async selector => await m.assertVisible(selector),
          tapOn: async selector => await m.tapOn(selector)
        })
      }
      const row = (id: string): string => 'chat-message-' + id
      const openMenu = async (id: string): Promise<void> => {
        if (web != null) {
          const selector = '[data-testid="' + row(id) + '"]'
          const node = await web.page.waitForSelector(selector, {
            timeout: 15000
          })
          assert(node != null)
          await node.scrollIntoView()
          await m.hoverOn({ css: selector, timeout: 5000 })
          await m.tapOn({
            css: selector + ' [aria-label="More message actions"]'
          })
        } else {
          const target = { id: row(id) }
          const bubbleId = 'chat-bubble-' + id
          const present = flattenPublicHierarchy(await m.hierarchy()).some(
            node => node.id === bubbleId && node.bounds != null
          )
          if (!present)
            await m.scrollUntilVisible({
              element: target,
              direction: 'up',
              timeout: 12000
            })
          await revealChatTarget(m, node => node.id === bubbleId)
          await m.longPressOn({ id: bubbleId })
          await m.assertVisible({ text: '^Reply$' })
        }
      }
      const field = { id: 'chat-composer' }
      const enterText = async (text: string): Promise<void> => {
        await m.inputText({ text, keyPress: platform === 'android' })
        assert.equal(await readChatComposer(m, platform, web), text)
      }
      const editButton = { text: '^Edit$' }
      const chooseEdit = async (expected: string): Promise<void> => {
        await m.tapOn(editButton)
        await m.assertVisible({ text: '^Editing your message$' })
        // On iOS the edit banner can appear before the text field shows the caption.
        await until(
          async () =>
            (await readChatComposer(m, platform, web)) === expected
              ? true
              : undefined,
          'the selected caption in the edit field',
          10000
        )
      }
      const draft = 'Please bring the equipment list.'
      await m.tapOn(field)
      await enterText(draft)
      if (web != null) {
        await web.page.evaluate(() => {
          const transfer = new DataTransfer()
          transfer.items.add(
            new File(['Team equipment list'], 'equipment.txt', {
              type: 'text/plain'
            })
          )
          const target = document.querySelector(
            '[data-testid="chat-drop-target"]'
          )
          if (target == null) throw Error('Attachment drop target unavailable')
          target.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer
            })
          )
        })
        await m.assertVisible({ text: '^Remove equipment.txt$' })
        await m.tapOn(field)
        const focused = async (): Promise<boolean> =>
          await web.page.$eval(
            '[data-testid="chat-composer"]',
            node => document.activeElement === node
          )
        assert(
          await focused(),
          'The staged draft field must have focus before the peer update'
        )
        const update = await peer.engine.sendText(
          room,
          'Equipment list confirmed ' + tag
        )
        assert(update != null)
        await m.assertVisible({ id: row(update.id) })
        assert(
          await focused(),
          'The peer update must preserve the focused draft'
        )
        const list = '[data-testid="chat-message-history"]'
        const history = await web.page.waitForSelector(list)
        assert(history != null)
        const scrollHistory = async (to: 'top' | 'end'): Promise<void> => {
          await web.web.evaluate(
            (css: string, end: boolean) => {
              const root = document.querySelector(css)!
              for (const node of [
                root,
                ...Array.from(root.querySelectorAll('*'))
              ])
                if (
                  node.scrollHeight > node.clientHeight + 4 &&
                  /auto|scroll/.test(getComputedStyle(node).overflowY)
                )
                  node.scrollTop = end ? node.scrollHeight : 0
            },
            list,
            to === 'end'
          )
        }
        assert(oldest != null)
        const oldestCss = '[data-testid="' + row(oldest) + '"]'
        await scrollHistory('top')
        assert.equal(
          await web.page.$(oldestCss),
          null,
          'The oldest message must wait for the earlier page'
        )
        // Activate the public history control as assistive technology can, while the
        // composer keeps keyboard focus. Verify the request and the restored field.
        await history.evaluate(element => {
          const control = Array.from(
            element.querySelectorAll<HTMLElement>('button,[role="button"]')
          ).find(button => button.innerText.trim() === 'Load earlier messages')
          if (control == null)
            throw Error('The history fixture needs an earlier page')
          control.click()
        })
        // The chat may have read the page already, looking for unread mentions:
        // the control then shows it with no request of its own. So the request
        // counts from the chat's opening, and the control by what it shows.
        const { response } = await web.network.waitForResponse(
          {
            url: '/messages?*before=',
            method: 'GET',
            where: request =>
              new URL(request.url).pathname.endsWith('/messages')
          },
          { timeout: 20000 }
        )
        assert.equal(response.status, 200)
        await until(
          async () => {
            await scrollHistory('top')
            return (await web.page.$(oldestCss)) == null ? undefined : true
          },
          'the oldest message, above the earlier page',
          15000
        )
        const parked = await web.page.$eval(
          '[data-testid="chat-composer"]',
          node => ({
            focused: document.activeElement === node,
            value: (node as HTMLTextAreaElement).value
          })
        )
        assert.deepEqual(parked, { focused: true, value: draft })
        await m.assertVisible({ text: '^Remove equipment.txt$' })
        await scrollHistory('end')
      }
      await openMenu(original.id)
      await chooseEdit(originalCaption)
      if (web != null) {
        const state = await web.page.evaluate(() => {
          const input = document.querySelector<HTMLTextAreaElement>(
            '[data-testid="chat-composer"]'
          )
          const attach = document.querySelector('[aria-label="Attach"]')
          if (input == null || attach == null)
            throw Error(
              'Expected the focused edit field and its attachment button'
            )
          return {
            value: input.value,
            caret: input.selectionEnd,
            focused: document.activeElement === input,
            disabled:
              attach.getAttribute('aria-disabled') === 'true' ||
              attach.hasAttribute('disabled')
          }
        })
        assert.deepEqual(state, {
          value: originalCaption,
          caret: originalCaption.length,
          focused: true,
          disabled: true
        })
      }
      const dismissAsk = async (): Promise<void> => {
        await dismissNotificationAskOn(
          {
            assertVisible: async selector => await m.assertVisible(selector),
            tapOn: async selector => await m.tapOn(selector)
          },
          1500
        )
      }
      assert.equal(await readChatComposer(m, platform, web), originalCaption)
      if (platform === 'android') {
        // A menu edit brings up the IME over the parked draft. One keyboard
        // Escape must reach the editor before the IME can consume it.
        await m.tapOn(field)
        assert(
          await keyboardShown(m, 5000),
          'The soft keyboard must be shown before testing Escape'
        )
        await m.pressKey({ key: 'escape' })
        await m.assertNotVisible({ text: '^Editing your message$' })
        assert.equal(await readChatComposer(m, platform, web), draft)
        await openMenu(original.id)
        await chooseEdit(originalCaption)
      }
      // Android's default element send-keys can replace a field. Type at the
      // live caret so the action exercises the same append as a keyboard.
      await m.inputText({ text: ' updated', keyPress: platform === 'android' })
      assert.equal(
        await readChatComposer(m, platform, web),
        originalCaption + ' updated'
      )
      await dismissAsk()
      // Use in-app Back so the two conversations retain their draft owner.
      await m.tapOn({ text: '^Back$', timeout: 10000 })
      const listId = 'chat-conversation-' + room
      await m.assertVisible({ id: listId })
      const openListedConversation = async (id: string): Promise<void> => {
        if (web != null) {
          // Back briefly leaves the previous list mounted. Maestro binds its
          // ID selector before scrolling the chosen row into view.
          await web.page.waitForFunction(
            id => {
              const rows = document.querySelectorAll(
                '[data-testid="' + id + '"]'
              )
              if (rows.length !== 1) return false
              const bounds = rows[0].getBoundingClientRect()
              return bounds.width > 0 && bounds.height > 0 && bounds.left >= 0
            },
            { timeout: 10000 },
            id
          )
        }
        await m.tapOn({ id })
      }
      const other =
        web == null
          ? flattenPublicHierarchy(await m.hierarchy())
              .map(node => node.id)
              .find(
                id =>
                  id?.startsWith('chat-conversation-cnv_') === true &&
                  id !== listId
              )
          : await web.page.evaluate(
              current =>
                Array.from(
                  document.querySelectorAll<HTMLElement>(
                    '[data-testid^="chat-conversation-cnv_"]'
                  )
                )
                  .map(node => node.dataset.testid)
                  .find(id => id !== current),
              listId
            )
      assert(
        other != null,
        'The fixture needs a second conversation for switching'
      )
      await openListedConversation(other)
      await m.assertVisible(field)
      await m.assertNotVisible({ text: '^Editing your message$' })
      await dismissAsk()
      await m.tapOn({ text: '^Back$', timeout: 10000 })
      await openListedConversation(listId)
      await m.assertVisible({ text: '^Editing your message$' })
      assert.equal(
        await readChatComposer(m, platform, web),
        originalCaption + ' updated'
      )

      await dismissAsk()
      await m.tapOn({ text: '^Cancel edit$', timeout: 10000 })
      if (web != null) await m.assertVisible({ text: '^Remove equipment.txt$' })
      assert.equal(await readChatComposer(m, platform, web), draft)
      await openMenu(original.id)
      await chooseEdit(originalCaption)
      await clearChatComposer(m, platform, originalCaption, web)
      const editedCaption = 'Updated handouts ' + tag + ' ' + previewPage.url
      await enterText(editedCaption)
      await m.assertVisible({
        id: 'chat-dismiss-link-preview',
        timeout: 18000
      })
      await m.tapOn({ text: '^Send$' })
      const expectSavedDraft = async (): Promise<void> => {
        if (platform !== 'android') {
          await m.assertNotVisible({
            text: '^Editing your message$',
            timeout: 12000
          })
          assert.equal(await readChatComposer(m, platform, web), draft)
          return
        }
        // Read the restored field and the absence of the edit banner in the
        // same Android frame while the encrypted save completes.
        const deadline = Date.now() + 40000
        do {
          const nodes = flattenPublicHierarchy(await m.hierarchy())
          const value = nodes.find(node => node.id === 'chat-composer')?.text
          const editing = nodes.some(
            node => node.text === 'Editing your message'
          )
          if (value === draft && !editing) return
          await delay(200)
        } while (Date.now() < deadline)
        throw Error(
          'The edit must close and restore the exact parked draft after saving'
        )
      }
      const readBack = async (body: string): Promise<MessageView> => {
        const deadline = Date.now() + 30000
        do {
          const seen = (await peer.engine.open(room)).messages.find(
            message => message.id === original.id
          )
          if (seen?.body === body && seen.edited) return seen
          await delay(200)
        } while (Date.now() < deadline)
        throw Error(
          body === ''
            ? 'Peer did not receive the cleared caption on the original'
            : 'Peer did not receive the updated caption on the original'
        )
      }
      await expectSavedDraft()
      const received = await readBack(editedCaption)
      assert.equal(received.seq, original.seq)
      assert.equal(received.sentAt, original.sentAt)
      assert.equal(received.senderUserId, original.senderUserId)
      assert.equal(received.preview?.title, previewPage.title)
      assert.deepEqual(received.attachments, original.attachments)
      for (const [i, ref] of received.attachments.entries()) {
        const bytes = await peer.engine.openAttachment(ref)
        assert.equal(
          createHash('sha256').update(bytes).digest('hex'),
          digests[i]
        )
      }
      await m.assertVisible({
        text: '^edited$',
        childOf: { id: row(original.id) }
      })
      await openMenu(original.id)
      await chooseEdit(editedCaption)
      await clearChatComposer(m, platform, editedCaption, web)
      await m.assertNotVisible({ id: 'chat-dismiss-link-preview' })
      // Removing the preview changes the composer height. Tap its settled Send
      // button after the card and multiline caption have collapsed.
      if (web == null) await m.waitForAnimationToEnd()
      await m.tapOn({ text: '^Send$' })
      await expectSavedDraft()
      const cleared = await readBack('')
      assert.deepEqual(cleared.attachments, original.attachments)
      assert.equal(cleared.preview, undefined)
      if (web != null) await m.tapOn({ text: '^Remove equipment.txt$' })
      await m.tapOn(field)
      await clearChatComposer(m, platform, draft, web)
      let keyboardReceipt = ''
      if (platform !== 'ios') {
        const emptyField = await readChatComposer(m, platform, web)
        if (web != null) await m.pressKey({ key: 'Up' })
        else await m.pressKey({ key: 'DPAD_UP' })
        await m.assertVisible({ text: '^Editing your message$' })
        assert.equal(await readChatComposer(m, platform, web), newest.body)
        if (web != null) {
          await m.pressKey({ key: 'Escape' })
          keyboardReceipt =
            'Chromium delivered Up and Escape to the focused field.'
        } else {
          await m.pressKey({ key: 'escape' })
          keyboardReceipt =
            'Android delivered Up and one keyboard Escape for each menu and keyboard edit.'
        }
        await m.assertNotVisible({ text: '^Editing your message$' })
        assert.equal(await readChatComposer(m, platform, web), emptyField)
      }
      await openMenu(incoming.id)
      await m.assertNotVisible(editButton)
      writeFileSync(
        join(ctx.runDir, 'recipient.txt'),
        [
          '$ e2e run messaging/chat/edit-message#edit',
          'The peer decrypted two unchanged ordinary files after the original caption was edited and cleared.',
          'The message ID, sequence, author, file keys and digests matched. The edited caption regenerated its private preview.',
          'The incoming message menu omitted Edit.',
          keyboardReceipt
        ]
          .filter(Boolean)
          .join('\n') + '\n'
      )
    } finally {
      peer.engine.stop()
    }
  } finally {
    author.engine.stop()
  }
}

export default defineHarness({
  id: 'messaging/chat/edit-message',
  title: 'Authors edit their original chat message or caption',
  kind: 'e2e',
  covers: [
    'src/app/chat/Composer.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/chatWorkspaceModel.ts',
    'src/app/chat/chatWebInteractions*',
    'android/app/src/main/java/app/teamstation/app/chat/ChatHardwareKeys.kt'
  ],
  stack: 'isolated',
  fixtures: ['messaging', 'messaging-dated'],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    },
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { edit }
})
