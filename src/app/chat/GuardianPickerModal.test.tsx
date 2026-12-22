import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { DmProxies, TeamStationClient } from '../../common/api'
import { propsAbove } from '../../test/fiberProps'
import { modalFadeEnds } from '../../test/modalFade'
import {
  preferMotion,
  restoreMotion,
  withMotion
} from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { CrossFade } from '../components/CrossFade'
import { Reveal } from '../components/Reveal'
import { ThemeProvider } from '../theme/ThemeContext'
import { GuardianPickerModal } from './GuardianPickerModal'

let root: Root | undefined
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 20))
}
async function settle(action: () => void = () => {}): Promise<void> {
  await act(async () => {
    action()
    await delay()
  })
}
const words = (): string => document.body.textContent ?? ''
const byId = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const answer = (
  kind: DmProxies['kind'],
  why: DmProxies['why'] = 'noAccount'
): DmProxies => ({
  player: { userId: 'usr_player', shortName: 'Riley Rookie' },
  kind,
  why,
  people: [
    {
      userId: 'usr_nora',
      shortName: 'Nora Nash',
      avatarUrl: null,
      affiliations: 'Guardian of Riley Rookie · Hawks'
    },
    {
      userId: 'usr_gale',
      shortName: 'Gale Guardian',
      avatarUrl: null,
      affiliations: ''
    }
  ]
})
async function render(
  dmProxies: TeamStationClient['dmProxies'],
  events: { chose: string[]; closed: number },
  visible?: boolean
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await settle(() => {
    root!.render(
      <ThemeProvider>
        <GuardianPickerModal
          visible={visible}
          client={{ dmProxies }}
          userId="usr_player"
          name="Riley R"
          onChoose={userId => {
            events.chose.push(userId)
          }}
          onClose={() => {
            events.closed++
          }}
        />
      </ThemeProvider>
    )
  })
}
afterEach(async function () {
  await settle(() => root?.unmount())
  root = undefined
})

describe('the picker of whom to message for a player who cannot sign in', function () {
  withMotion()

  it('says the player has no account and lists their guardians to choose from', async function () {
    const asked: string[] = []
    const events = { chose: [] as string[], closed: 0 }
    await render(async userId => {
      asked.push(userId)
      return answer('guardians')
    }, events)
    expect(asked).deep.equals(['usr_player'])
    expect(words()).contains("Riley Rookie doesn't have an account")
    expect(words()).contains('Choose a guardian to message')
    expect(words()).contains('Guardian of Riley Rookie · Hawks')
    expect(byId('dm-proxy-usr_nora')?.getAttribute('aria-label')).equals(
      'Message Nora Nash'
    )
    await settle(() => {
      byId('dm-proxy-usr_gale')!.click()
    })
    expect(events.chose).deep.equals(['usr_gale'])
    expect(events.closed).equals(0)
  })

  it('says a player under 13 with an account cannot use chat yet', async function () {
    await render(async () => answer('guardians', 'tooYoung'), {
      chose: [],
      closed: 0
    })
    expect(words()).contains("Riley Rookie can't use chat yet")
    expect(words()).not.contains('account')
  })

  it('asks for a coach when the player has no guardian to message', async function () {
    await render(async () => answer('coaches'), { chose: [], closed: 0 })
    expect(words()).contains('Choose a coach to message')
    expect(words()).not.contains('Choose a guardian')
  })

  it('names the player from the caller until the answer comes, then closes on Cancel', async function () {
    let finish!: (value: DmProxies) => void
    const events = { chose: [] as string[], closed: 0 }
    await render(
      async () =>
        await new Promise<DmProxies>(resolve => {
          finish = resolve
        }),
      events
    )
    // Only the name until the server says why.
    expect(words()).contains('Riley R')
    expect(words()).not.contains('account')
    expect(words()).contains('Loading')
    await settle(() => {
      byId('dm-proxy-cancel')!.click()
    })
    expect(events.closed).equals(1)
    expect(events.chose).deep.equals([])
    await settle(() => {
      finish(answer('guardians'))
    })
  })

  it('says when the list cannot be read, still offering Cancel', async function () {
    const events = { chose: [] as string[], closed: 0 }
    await render(async () => {
      throw new Error('offline')
    }, events)
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The conversation could not be started.'
    )
    await settle(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Cancel"][role="button"]')!
        .click()
    })
    expect(events.closed).equals(1)
  })

  it('keeps to the name alone when the read fails, saying nothing of why', async function () {
    await render(
      async () => {
        throw new Error('offline')
      },
      { chose: [], closed: 0 }
    )
    expect(words()).contains('Riley R')
    expect(words()).not.contains('account')
    expect(words()).not.contains('chat yet')
  })

  it('falls back on the caller’s name when the server names the player with nothing', async function () {
    await render(
      async () => ({
        ...answer('guardians'),
        player: { userId: 'usr_player', shortName: '' }
      }),
      { chose: [], closed: 0 }
    )
    expect(words()).contains("Riley R doesn't have an account")
  })

  it('ignores an answer that comes after it has gone', async function () {
    let finish!: (value: DmProxies) => void
    await render(
      async () =>
        await new Promise<DmProxies>(resolve => {
          finish = resolve
        }),
      { chose: [], closed: 0 }
    )
    await settle(() => root?.unmount())
    root = undefined
    await settle(() => {
      finish(answer('guardians'))
    })
    expect(words()).not.contains('Nora Nash')
  })

  it('kept drawn while hidden, reads nobody until it is up, fades out as it was and reads anew at each opening', async function () {
    let asked = 0
    // One client throughout, as a page keeps.
    const proxies = async (): Promise<DmProxies> => {
      asked++
      return answer(asked === 1 ? 'guardians' : 'coaches')
    }
    const events = { chose: [] as string[], closed: 0 }
    await render(proxies, events, false)
    expect(asked).equals(0)
    expect(byId('dm-proxy-picker')).equals(null)
    await render(proxies, events, true)
    expect(asked).equals(1)
    expect(words()).contains('Choose a guardian to message')
    await render(proxies, events, false)
    // Fading out, with what it had.
    expect(words()).contains('Choose a guardian to message')
    await modalFadeEnds()
    expect(byId('dm-proxy-picker')).equals(null)
    expect(asked).equals(1)
    await render(proxies, events, true)
    expect(asked).equals(2)
    expect(words()).contains('Choose a coach to message')
    // Opened again before it had gone, it is a new one all the same.
    await render(proxies, events, false)
    await render(proxies, events, true)
    expect(asked).equals(3)
  })
})

describe('the picker of whom to message as a slow answer comes', function () {
  afterEach(restoreMotion)

  /** Opens it and answers once it is up; what `state` read on the way. */
  async function answered(
    give: (ends: {
      resolve: (value: DmProxies) => void
      reject: (error: Error) => void
    }) => void,
    state: () => string,
    done: () => boolean
  ): Promise<string[]> {
    let ends!: Parameters<typeof give>[0]
    await render(
      async () =>
        await new Promise<DmProxies>((resolve, reject) => {
          ends = { resolve, reject }
        }),
      { chose: [], closed: 0 }
    )
    const seen = statesSeen(document.body, state)
    await settle(() => {
      give(ends)
    })
    for (let tries = 0; tries < 150 && !done(); tries++) await settle()
    return seen
  }
  /** What the sheet holds, and whether it can be seen. */
  const state = (): string => {
    const held = words().includes('Loading')
      ? 'loading'
      : words().includes('could not')
        ? 'failed'
        : 'people'
    const { opacity } = byId('dm-proxy-picker')!.style
    return `${held} ${opacity === '0' ? 'unseen' : 'seen'}`
  }

  for (const [what, give] of [
    [
      'people',
      ends => {
        ends.resolve(answer('guardians'))
      }
    ],
    [
      'failed',
      ends => {
        ends.reject(new Error('offline'))
      }
    ]
  ] as Array<[string, Parameters<typeof answered>[0]]>) {
    it(`eases its height as its ${what === 'people' ? 'people come' : 'read fails'}, the old and new crossing`, async function () {
      await preferMotion(false)
      await answered(give, state, () => state() === `${what} seen`)
      const first = document.querySelector(
        what === 'people'
          ? '[data-testid="dm-proxy-usr_nora"]'
          : '[role="alert"]'
      )!
      const heading = document.querySelector('[role="heading"]')!
      for (const node of [first, heading]) {
        expect(propsAbove<object>(node, Reveal)[0]).includes({ resizes: true })
        expect(propsAbove(node, CrossFade)).length(1)
      }
      expect(propsAbove<{ id: string }>(first, CrossFade)[0].id).equals(what)
    })

    it(`changes size only while it is faded out as its ${what === 'people' ? 'people come' : 'read fails'}, with Reduce Motion on`, async function () {
      await preferMotion(true)
      const seen = await answered(
        give,
        state,
        () =>
          state() === `${what} seen` &&
          byId('dm-proxy-picker')!.style.opacity === '1'
      )
      expect(seen.find(entry => entry.startsWith(what))).equals(
        `${what} unseen`
      )
      expect(state()).equals(`${what} seen`)
    })
  }
})
