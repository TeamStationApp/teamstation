import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { FixtureManifest } from '../../core/fixtures'
import { moved, NARROW, openPath, signedIn } from './session'

const WORLD: FixtureManifest = {
  world: 'umpire-league',
  nonce: 'n1',
  accounts: {},
  ids: { browserNow: '2038-04-01T12:00:00Z', yearShift: '11' }
}

function fakeContext(): {
  ctx: any
  opened: Array<{ size: unknown; emulation: unknown }>
  links: string[]
  signedInAs: string[]
} {
  const opened: Array<{ size: unknown; emulation: unknown }> = []
  const links: string[] = []
  const signedInAs: string[] = []
  const web = {
    m: {
      openLink: async ({ link }: { link: string }) => {
        links.push(link)
      }
    },
    page: { evaluate: async (fn: () => Promise<void>) => undefined }
  }
  return {
    opened,
    links,
    signedInAs,
    ctx: {
      stack: { origin: 'https://stack.example.test' },
      browser: async (size: unknown, emulation: unknown) => {
        opened.push({ size, emulation })
        return web
      },
      signIn: async (role: string, on: unknown) => {
        expect(on).equals(web.m)
        signedInAs.push(role)
      }
    }
  }
}

describe('the umpire world session', function () {
  it('moves legacy dates as the world moved them', function () {
    expect(moved(WORLD, '2027-04-04T00:00:00Z')).equals('2038-04-04T00:00:00Z')
    expect(() => moved({ ...WORLD, ids: {} }, '2027-04-04')).throws(
      'names no yearShift'
    )
  })

  it('signs a person in on the world’s clock, in Los Angeles unless told, and opens a page', async function () {
    const { ctx, opened, links, signedInAs } = fakeContext()
    await signedIn(ctx, WORLD, 'uma', NARROW, {
      timeZone: 'America/Los_Angeles',
      path: '/umpires/lea_1'
    })
    expect(opened[0]).deep.equals({
      size: NARROW,
      emulation: {
        timeZone: 'America/Los_Angeles',
        clock: '2038-04-01T12:00:00Z'
      }
    })
    expect(signedInAs).deep.equals(['uma'])
    expect(links).deep.equals([
      'https://stack.example.test/sign-in',
      'https://stack.example.test/umpires/lea_1'
    ])
    await signedIn(ctx, WORLD, 'ada', NARROW, { clock: false })
    expect(opened[1].emulation).deep.equals({
      timeZone: 'America/Los_Angeles'
    })
    await signedIn(ctx, WORLD, 'ada', NARROW, {
      clock: false,
      timeZone: 'America/Chicago'
    })
    expect(opened[2].emulation).deep.equals({ timeZone: 'America/Chicago' })
    expect(links).lengthOf(4)
  })

  it('opens a path and waits for its text', async function () {
    const { ctx } = fakeContext()
    const waited: unknown[] = []
    const web = {
      m: { openLink: async () => undefined },
      page: {
        waitForFunction: async (...args: unknown[]) => {
          waited.push(args[2])
        },
        evaluate: async () => undefined
      }
    }
    await openPath(ctx, web as never, '/x', 'Sign Up')
    expect(waited).deep.equals(['Sign Up'])
  })
})
