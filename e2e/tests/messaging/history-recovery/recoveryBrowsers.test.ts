import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../../core/spec'
import { withStubbedSignIn } from '../../../rigs/chat/messageLinkUi.test'
import { fakeWeb, meshSession } from '../../../rigs/umpires/web.test'
import {
  approve,
  type Profile,
  type Recovery,
  recoveryWorld,
  settledApproval,
  whileReturning
} from './recoveryBrowsers'

const ORIGIN = 'https://stack.example.test'
const AWAY = 'https://pages.example.test'

const cookie = (value: string): unknown => ({
  cookies: [
    { name: 'ts_session', value, domain: 'stack.example.test', path: '/' }
  ]
})

describe('a recovery profile in a mesh browser', function () {
  it('signs in by cookie, and again when it comes back signed out', async function () {
    const fake = fakeWeb('')
    const { body } = fake.dom.window.document
    const web = meshSession(fake)
    const did: unknown[] = []
    Object.assign(fake.m, {
      setCookies: async (value: unknown) => {
        did.push(value)
        body.innerHTML = '<a aria-label="Account, Ken Griffey"></a>'
      },
      openLink: async ({ link }: { link: string }) => {
        did.push(link)
      },
      assertVisible: async () => undefined
    })
    const ctx = {
      stack: { origin: ORIGIN, pagesOrigin: AWAY },
      fixture: async () => ({
        accounts: {
          holder: {
            email: 'holder@example.test',
            password: 'invented',
            displayName: 'Ken Griffey'
          }
        },
        ids: {}
      }),
      browser: async () => web
    } as unknown as HarnessContext

    const asked = await withStubbedSignIn(async () => {
      const world = await recoveryWorld(ctx)
      const profile = await world.attach('holder', 'laptop')
      expect(did).deep.equals([cookie('session-1'), ORIGIN, `${ORIGIN}/chat`])

      // Back with its session still good: no sign-in.
      did.length = 0
      await world.close(profile)
      expect(await world.attach('holder', 'laptop')).equals(profile)
      expect(did).deep.equals([
        `${AWAY}/offline/laptop`,
        ORIGIN,
        `${ORIGIN}/chat`
      ])

      // Back after another device's reset revoked it.
      did.length = 0
      await world.close(profile)
      body.innerHTML = '<input aria-label="E-mail address">'
      await world.attach('holder', 'laptop')
      expect(did).deep.equals([
        `${AWAY}/offline/laptop`,
        ORIGIN,
        cookie('session-2'),
        ORIGIN,
        `${ORIGIN}/chat`
      ])
    })
    expect(
      asked.filter(url => url === `${ORIGIN}/api/v1/auth/password`)
    ).length(2)
  })
})

/** A holder's screen whose Approve button is at `tops[n]` on the nth read. */
function approvalPage(
  tops: number[],
  html: (read: number) => string
): { r: Recovery; holder: Profile; did: unknown[]; reads: () => number } {
  const fake = fakeWeb('')
  const did: unknown[] = []
  let reads = 0
  const holder = {
    m: {
      assertVisible: async ({ text }: { text: string }) => {
        did.push(['sees', text])
      },
      tapOn: async ({ text }: { text: string }) => {
        did.push(['taps', text, reads])
      }
    }
  } as unknown as Profile
  const r = {
    read: async (_holder: Profile, script: string) => {
      const { body } = fake.dom.window.document
      body.innerHTML = html(reads)
      const button = body.querySelector('[aria-label]')
      const y = tops[Math.min(reads, tops.length - 1)]
      if (button !== null)
        button.getBoundingClientRect = () =>
          new fake.dom.window.DOMRect(10, y, 878, 48)
      reads += 1
      return String((await fake.m.evalBrowserScript({ script })).data)
    }
  } as unknown as Recovery
  return { r, holder, did, reads: () => reads }
}

const CARD =
  '<p>Old safety words</p><div aria-label="Approve Ken Griffey">Approve</div>'

describe('the approval of a member’s new keys', function () {
  it('taps Approve only once the button holds still', async function () {
    const page = approvalPage([900, 700, 500, 420], () => CARD)
    await approve(page.r, page.holder)
    // Four reads to reach its place, then three more that agree.
    expect(page.did).deep.equals([
      ['taps', 'Review', 0],
      ['sees', 'OLD SAFETY WORDS'],
      ['taps', 'Approve', 7]
    ])
  })

  it('does not settle while the card is missing or its members are loading', async function () {
    const page = approvalPage([420], read =>
      read < 4 ? '<p>Hello</p>' : read < 8 ? `<p>Loading…</p>${CARD}` : CARD
    )
    await settledApproval(page.r, page.holder)
    expect(page.reads()).equals(12)
  })
})

describe('a wait for what a returning holder causes', function () {
  const never = new Promise<void>(() => undefined)

  it('ends with the return’s own error', async function () {
    const error = await whileReturning(
      Promise.reject(new Error('sign-in refused')),
      never
    ).catch((caught: unknown) => caught)
    expect(String(error)).equals('Error: sign-in refused')
  })

  it('goes on once the holder is back, and ends with the wait', async function () {
    let met = (): void => undefined
    const wait = new Promise<void>(resolve => {
      met = resolve
    })
    let done = false
    const both = whileReturning(Promise.resolve('back'), wait).then(() => {
      done = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(done, 'the return alone').equals(false)
    met()
    await both
  })
})
