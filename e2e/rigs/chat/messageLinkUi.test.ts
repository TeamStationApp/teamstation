import { expect } from 'chai'
import { describe, it } from 'mocha'

import { testPasswordParameters } from '../../../src/test/passwordFixtures'
import type { MaestroDevice } from '../../core/maestro'
import type { HarnessContext } from '../../core/spec'
import type { PublicNode } from '../chat2Maestro'
import { fakeWeb, here, meshSession } from '../umpires/web.test'
import type { ChatLinkFixture } from './messageLinkFixture'
import {
  chatLinkUi,
  clearChatComposer,
  readChatComposer,
  revealChatTarget
} from './messageLinkUi'

/**
 * Answers the API's password sign-in in place of `fetch` while `act` runs:
 * the first sign-in gets the token `session-1`, the next `session-2`.
 * Resolves to the addresses asked for.
 */
export async function withStubbedSignIn(
  act: () => Promise<void>
): Promise<string[]> {
  const real = globalThis.fetch
  const asked: string[] = []
  let sessions = 0
  globalThis.fetch = async input => {
    const url = input instanceof Request ? input.url : String(input)
    asked.push(url)
    if (url.endsWith('/auth/password/parameters'))
      return Response.json(testPasswordParameters)
    if (!url.endsWith('/auth/password'))
      throw new Error(`the stub has no answer for ${url}`)
    sessions++
    return Response.json({
      token: `session-${sessions}`,
      expiresAt: '2030-01-01T00:00:00.000Z',
      user: {
        id: 'usr_1111111111111111111112',
        displayName: 'Ken Griffey',
        isAdmin: false
      }
    })
  }
  try {
    await act()
  } finally {
    globalThis.fetch = real
  }
  return asked
}

describe('native message link targets', function () {
  it('reveals a covered first line and waits for its actual tap position to settle', async function () {
    const positions = [20, 150, 162, 162]
    const gestures: unknown[] = []
    let reads = 0
    const node = (id: string, y: number, height: number): PublicNode => ({
      id,
      bounds: { x: 0, y, width: 300, height }
    })
    const device: MaestroDevice = {
      screenshot: async () => new Uint8Array(),
      state: async () => ({}),
      detach: async () => undefined,
      hierarchy: async () => ({
        nodes: [
          node('chat-conversation-identity', 0, 80),
          node('chat-pinned-band', 80, 50),
          node('body', positions[reads++], 350),
          node('chat-composer-band', 600, 50)
        ]
      }),
      dragAndDrop: async (gesture: unknown) => gestures.push(gesture)
    }

    const body = await revealChatTarget(device, item => item.id === 'body', 9)
    expect(gestures).to.have.length(1)
    expect(reads).to.equal(4)
    expect(body.y + 9).to.equal(171)
  })
})

describe('clearing a retained Android draft', function () {
  for (const attachment of [false, true]) {
    it(
      'clears literal Message after an ineffective erase with ' +
        (attachment ? 'a staged file' : 'text only'),
      async function () {
        let value = 'Message'
        let deletes = 0
        const device: MaestroDevice = {
          screenshot: async () => new Uint8Array(),
          state: async () => ({}),
          detach: async () => undefined,
          tapOn: async () => {},
          eraseText: async () => {},
          copyTextFrom: async () => ({
            data: value === '' ? 'Message' : value
          }),
          hierarchy: async () => ({
            nodes: value !== '' || attachment ? [{ id: 'chat-send' }] : []
          }),
          pressKey: async ({ key }: { key: string }) => {
            if (key === 'BACKSPACE') {
              value = value.slice(0, -1)
              deletes++
            }
          },
          inputText: async ({ text }: { text: string }) => {
            value += text
          }
        }
        await clearChatComposer(device, 'android', value)
        expect(value).equals('')
        expect(deletes).equals(attachment ? 8 : 7)
      }
    )
  }
})

describe('a chat link in a mesh browser', function () {
  const ORIGIN = 'https://stack.example.test'

  it('reads the composer, and says when there is none', async function () {
    const web = meshSession(
      here(
        fakeWeb('<textarea data-testid="chat-composer">On my way</textarea>')
      )
    )
    expect(await readChatComposer(web.m, 'web', web)).equals('On my way')
    web.dom.window.document.body.innerHTML = ''
    const error = await readChatComposer(web.m, 'web', web).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('No chat composer to read')
  })

  it('signs in by cookie, puts off a chat request, approves its code and waits for the composer', async function () {
    this.timeout(20_000)
    const fake = fakeWeb(
      '<div role="dialog">Edgar Martinez asks to read your chats <button>Later</button></div>'
    )
    const { body } = fake.dom.window.document
    const web = meshSession(here(fake))
    const did: unknown[] = []
    Object.assign(fake.m, {
      setCookies: async (value: unknown) => {
        did.push(['setCookies', value])
      },
      grantPermissions: async ({ origin }: { origin: string }) => {
        did.push(['grantPermissions', origin])
      },
      openLink: async (value: unknown) => {
        did.push(['openLink', value])
      },
      hierarchy: async () => ({ nodes: [] }),
      tapOn: async ({ text }: { text: string }) => {
        did.push(['tapOn', text])
        body.innerHTML = '<p aria-label="Six-digit code 123 456"></p>'
      }
    })
    const observer = {
      approve: async (code: string, platform: string) => {
        did.push(['approve', code, platform])
        body.innerHTML = '<textarea data-testid="chat-composer"></textarea>'
      }
    } as unknown as Parameters<typeof chatLinkUi>[2]
    const fixture = {
      origin: ORIGIN,
      conversationId: 'room/1',
      observer: { actor: 'observer', keyFile: '' },
      people: {
        observer: { email: 'observer@example.test', password: 'invented' }
      }
    } as unknown as ChatLinkFixture
    const ctx = { browser: async () => web } as unknown as HarnessContext

    const asked = await withStubbedSignIn(async () => {
      const ui = await chatLinkUi(ctx, fixture, observer, 'web')
      expect(ui.web).equals(web)
      await ui.enter()
    })
    expect(asked).deep.equals([
      `${ORIGIN}/api/v1/auth/password/parameters`,
      `${ORIGIN}/api/v1/auth/password`
    ])
    expect(did).deep.equals([
      [
        'setCookies',
        {
          cookies: [
            {
              name: 'ts_session',
              value: 'session-1',
              domain: 'stack.example.test',
              path: '/',
              httpOnly: true,
              secure: true,
              sameSite: 'Lax'
            }
          ]
        }
      ],
      ['grantPermissions', ORIGIN],
      ['openLink', { link: `${ORIGIN}/chat/room%2F1` }],
      ['tapOn', '^Later$'],
      ['approve', '123456', 'web']
    ])
  })
})
