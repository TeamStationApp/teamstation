import assert from 'node:assert/strict'

import type { TeamStationClient } from '../../../../src/common/api'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  authenticatedActor,
  type ChatLinkFixture,
  fixtureFor,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { until } from '../../../rigs/chat2Maestro'

type Provider = Awaited<ReturnType<typeof providerFor>>

async function viewer(
  ctx: HarnessContext,
  f: ChatLinkFixture,
  provider: Provider
): Promise<WebSession> {
  const { enter, web } = await chatLinkUi(
    ctx,
    f,
    provider,
    'web',
    undefined,
    undefined,
    { width: 1280, height: 820 }
  )
  assert(web != null)
  await enter()
  await dismissNotificationAskOn(web.m)
  return web
}

/** Check only the chats in this comparison. Other scope chats also appear. */
async function order(
  ctx: HarnessContext,
  web: WebSession,
  checkpoint: string,
  ids: string[]
): Promise<void> {
  const read = async (): Promise<string[]> =>
    await web.page.evaluate(
      (wanted: string[]) =>
        Array.from(
          document.querySelectorAll('[data-testid^="chat-conversation-"]')
        )
          .map(row =>
            row.getAttribute('data-testid')!.slice('chat-conversation-'.length)
          )
          .filter(id => wanted.includes(id)),
      ids
    )
  await until(
    async () => ((await read()).join() === ids.join() ? true : undefined),
    checkpoint
  )
  await ctx.checkpoint(
    checkpoint,
    {
      readBack: async () => {
        assert.deepEqual(await read(), ids)
      }
    },
    web.m
  )
}

async function rooms(f: ChatLinkFixture): Promise<{
  client: TeamStationClient
  teammate: string
  older: string
  direct: string
}> {
  const { client } = await authenticatedActor(f, f.observer, 'provider')
  const teammate = f.people.teammate.userId
  const older = (await client.createDm([teammate])).id
  return { client, teammate, older, direct: f.conversationId }
}

async function ownPost(ctx: HarnessContext): Promise<void> {
  const f = await fixtureFor(ctx)
  const { older, direct } = await rooms(f)
  const author = await providerFor(f, f.observer)
  try {
    const peer = await providerFor(f, f.sender)
    try {
      const group = author.engine
        .conversations()
        .find(chat => chat.kind === 'teamMembers')!.id
      await author.engine.sendText(older, 'Field directions')
      await peer.engine.sendText(direct, 'Practice begins at noon.')
      await peer.engine.sendText(group, 'Please bring water.')
      const a = await viewer(ctx, f, author)
      const b = await viewer(ctx, { ...f, observer: f.sender }, peer)
      await order(ctx, a, 'ordinary-group-follows-dms', [direct, older, group])
      const earned = await author.engine.sendText(
        group,
        'Meet at the field before practice.'
      )
      assert(earned != null)
      await order(ctx, a, 'own-group-post-rises', [group, direct, older])
      await a.m.tapOn({ id: 'chat-conversation-' + group })
      await a.m.assertVisible({ text: 'Meet at the field before practice.' })
      await dismissNotificationAskOn(a.m, 6000)
      await a.page.waitForSelector('[data-testid="notification-ask"]', {
        hidden: true
      })
      await a.m.takeScreenshot({ path: ctx.artifact('order-after.png') })
      await peer.engine.sendText(direct, 'Meet you there.')
      await peer.engine.sendText(group, 'Water is ready.')
      await order(ctx, a, 'later-reply-preserves-rank', [direct, group, older])
      await until(
        async () =>
          (
            await a.page.$eval(
              '[data-testid="chat-conversation-' + group + '"]',
              row => row.textContent
            )
          )?.includes('Water is ready.') === true
            ? true
            : undefined,
        'latest group preview'
      )
      await order(ctx, b, 'peer-sees-own-group-first', [group, direct])
      await author.engine.deleteMessage(group, earned.id)
      await a.m.openLink({ link: f.origin + '/chat' })
      await order(ctx, a, 'deleted-own-post-rank-after-reload', [
        direct,
        group,
        older
      ])
    } finally {
      peer.engine.stop()
    }
  } finally {
    author.engine.stop()
  }
}

async function mentioned(ctx: HarnessContext): Promise<void> {
  const f = await fixtureFor(ctx)
  const { client, teammate, older, direct } = await rooms(f)
  const group = (await client.createDm([f.people.sender.userId, teammate])).id
  const author = await providerFor(f, f.observer)
  try {
    const peer = await providerFor(f, f.sender)
    try {
      const other = { ...f, observer: f.teammate, conversationId: older }
      const third = await providerFor(other, f.teammate)
      try {
        await author.engine.sendText(older, 'Field directions')
        const a = await viewer(ctx, f, author)
        const c = await viewer(ctx, other, third)
        const mention = await peer.engine.sendText(
          group,
          'Please confirm the lineup.',
          { mentions: [f.people.observer.userId] }
        )
        assert(mention != null)
        await order(ctx, a, 'mention-rises-for-recipient', [group, older])
        await order(ctx, c, 'unmentioned-viewer-order', [older, group])
        await peer.engine.sendText(direct, 'Practice moved.')
        await peer.engine.sendText(group, 'See you there.')
        await order(ctx, a, 'ordinary-group-dm-reply-keeps-rank', [
          direct,
          group,
          older
        ])
        await peer.engine.deleteMessage(group, mention.id)
        await a.m.openLink({ link: f.origin + '/chat' })
        await c.m.openLink({ link: f.origin + '/chat' })
        await order(ctx, a, 'deleted-mention-rank-after-reload', [
          direct,
          group,
          older
        ])
        await order(ctx, c, 'third-viewer-rank-after-reload', [older, group])
      } finally {
        third.engine.stop()
      }
    } finally {
      peer.engine.stop()
    }
  } finally {
    author.engine.stop()
  }
}

export default defineHarness({
  id: 'messaging/chat/list-order',
  title: 'Conversation order follows personal posts and mentions',
  kind: 'e2e',
  covers: [
    'src/app/chat/chatModel.ts',
    'src/app/chat/engine/sync.ts',
    'src/server/chat/listing.ts'
  ],
  stack: 'isolated',
  exclusive: false,
  fixtures: ['messaging'],
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'own-group-post': ownPost, 'mentioned-viewer': mentioned }
})
