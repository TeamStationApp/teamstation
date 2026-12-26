import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asChatConversation,
  type ChatConversation,
  type ChatPerson,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { chatAgeRecord, TestChatAge } from '../../test/chatAgeTesting'
import { heroSlugLines } from '../../test/heroSlugTesting'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { chat } from './chatViews.test.helpers'
import { IncludeAdultSheet } from './IncludeAdultSheet'
import { PersonMessageButton } from './PersonMessageButton'

let root: Root | undefined
const person: ChatPerson = {
  userId: 'usr_recipient',
  shortName: 'Mike T',
  avatarUrl: null,
  affiliations: ''
}
const conversation = asChatConversation(
  chat({ id: 'cnv_direct', title: 'Mike T' })
)
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 20))
}
const message = (): HTMLElement | null =>
  document.querySelector('[data-testid="person-message"]')
const words = (): string => document.body.textContent ?? ''
const sheet = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-sheet"]')
/** The line that says why no conversation came, but not one closing. */
const alert = (): Element | null =>
  [...document.querySelectorAll('[role="alert"]')].find(
    node => node.closest('[aria-hidden="true"]') == null
  ) ?? null
const row = (): HTMLElement | null =>
  document.querySelector('[data-testid="person-message-row"]')
const pillRoom = (): HTMLElement | null =>
  document.querySelector('[data-testid="person-message-room"]')
const agree = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-adult"]')
const decline = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-close"]')
const ok = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-ok"]')
function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let complete!: (value: T) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    complete = resolve
    fail = reject
  })
  return { promise, resolve: complete, reject: fail }
}
async function settle(action: () => void = () => {}): Promise<void> {
  await act(async () => {
    action()
    await delay()
  })
}
async function render(
  client: Partial<TeamStationClient>,
  onOpenChat: (chat: {
    id: string
    title: string
  }) => void | Promise<void> = () => {},
  userId = person.userId
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await settle(() => {
    root!.render(
      <ThemeProvider>
        <PersonMessageButton
          name="Mike T"
          client={client as TeamStationClient}
          userId={userId}
          onOpenChat={onOpenChat}
        />
      </ThemeProvider>
    )
  })
}
afterEach(async function () {
  await settle(() => root?.unmount())
  root = undefined
})

/** Sizes the window, as the breakpoint reads it; returns the undo. */
function windowWidth(width: number): () => void {
  const old = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientWidth'
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => width
  })
  window.dispatchEvent(new window.Event('resize'))
  return () => {
    if (old != null)
      Object.defineProperty(document.documentElement, 'clientWidth', old)
    else
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
    window.dispatchEvent(new window.Event('resize'))
  }
}

describe('the person Message hero action', function () {
  it('waits for the reach and hides people the reader cannot message, or a failed lookup', async function () {
    const lookup = deferred<'direct' | 'proxies' | null>()
    const client = {
      dmReach: async (userId: string) => {
        expect(userId).equals(person.userId)
        return await lookup.promise
      }
    }
    await render(client)
    expect(message()).equals(null)
    await settle(() => {
      lookup.resolve('direct')
    })
    expect(message()).not.equals(null)
    await render({ dmReach: async () => null })
    expect(message()).equals(null)
    await render({
      dmReach: async () => {
        throw new Error('offline')
      }
    })
    expect(message()).equals(null)
  })

  it('draws a role-badge-size pill with a chat icon, named for the person', async function () {
    const undo = windowWidth(1024)
    try {
      await render({ dmReach: async () => 'direct' })
      const button = message()!
      expect(button.getAttribute('aria-label')).equals('Message Mike T')
      expect(button.getAttribute('role')).equals('button')
      expect(button.textContent).contains('Message')
      // The chat glyph comes first, drawn from the icon font.
      const glyph = button.firstElementChild as HTMLElement
      expect(glyph.textContent).equals('chat')
      expect(glyph.style.fontFamily).contains('Material Symbols')
      // A role badge's height ("League admin"), not the tab bar's.
      expect(getComputedStyle(button).minHeight).equals('24px')
    } finally {
      undo()
    }
  })

  it('draws the icon alone on a phone, still named for the person', async function () {
    const undo = windowWidth(390)
    try {
      await render({ dmReach: async () => 'direct' })
      const button = message()!
      expect(button.getAttribute('aria-label')).equals('Message Mike T')
      expect(button.textContent).equals('chat')
      expect(getComputedStyle(button).minWidth).equals('24px')
    } finally {
      undo()
    }
  })

  it('is labelled Message alone for a person it may not name', async function () {
    if (root == null) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await settle(() => {
      root!.render(
        <ThemeProvider>
          <PersonMessageButton
            name=""
            client={
              { dmReach: async () => 'direct' } as unknown as TeamStationClient
            }
            userId={person.userId}
            onOpenChat={() => {}}
          />
        </ThemeProvider>
      )
    })
    expect(message()?.getAttribute('aria-label')).equals('Message')
  })

  it('opens the picker for a player who cannot sign in, and messages whom it chooses', async function () {
    const calls: string[][] = []
    const opened: unknown[] = []
    await render(
      {
        dmReach: async () => 'proxies',
        dmProxies: async () => ({
          player: { userId: person.userId, shortName: 'Mike T' },
          kind: 'guardians' as const,
          why: 'noAccount' as const,
          people: [{ ...person, userId: 'usr_guardian', shortName: 'Gwen G' }]
        }),
        createDm: async ids => {
          calls.push(ids)
          return conversation
        }
      },
      chat => {
        opened.push(chat)
      }
    )
    await settle(() => {
      message()!.click()
    })
    expect(words()).contains("Mike T doesn't have an account")
    await settle(() => {
      document
        .querySelector<HTMLElement>('[data-testid="dm-proxy-usr_guardian"]')!
        .click()
    })
    expect(calls).deep.equals([['usr_guardian']])
    expect(opened).length(1)
    expect(document.querySelector('[data-testid="dm-proxy-picker"]')).equals(
      null
    )
  })

  it('closes the picker on Cancel and messages nobody', async function () {
    let made = 0
    await render(
      {
        dmReach: async () => 'proxies',
        dmProxies: async () => ({
          player: { userId: person.userId, shortName: 'Mike T' },
          kind: 'coaches' as const,
          why: 'noAccount' as const,
          people: [{ ...person, userId: 'usr_coach', shortName: 'Cory C' }]
        }),
        createDm: async () => {
          made++
          return conversation
        }
      },
      undefined
    )
    await settle(() => {
      message()!.click()
    })
    expect(words()).contains('Choose a coach to message')
    await settle(() => {
      document
        .querySelector<HTMLElement>('[data-testid="dm-proxy-cancel"]')!
        .click()
    })
    expect(document.querySelector('[data-testid="dm-proxy-picker"]')).equals(
      null
    )
    expect(made).equals(0)
  })

  it('opens the exact conversation and prevents duplicates while creation and navigation finish', async function () {
    const created = deferred<ChatConversation>()
    const navigated = deferred<undefined>()
    const calls: string[][] = []
    const opened: unknown[] = []
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async ids => {
          calls.push(ids)
          return await created.promise
        }
      },
      async chat => {
        opened.push(chat)
        await navigated.promise
      }
    )
    await settle(() => {
      message()!.click()
      message()!.click()
    })
    expect(calls).deep.equals([[person.userId]])
    await settle(() => {
      created.resolve(conversation)
    })
    expect(opened).deep.equals([
      { id: conversation.id, title: conversation.title }
    ])
    await settle(() => {
      message()!.click()
    })
    expect(calls).length(1)
    await settle(() => {
      navigated.resolve(undefined)
    })
    expect(message()!.getAttribute('aria-disabled')).not.equals('true')
  })

  it('keeps failed creation retryable, including malformed adult requirements', async function () {
    const failures = [
      new Error('offline'),
      new HttpError('forbidden', 'Include an adult', {
        reason: 'adultRequired',
        playerIds: []
      }),
      new HttpError('forbidden', 'Include an adult', {
        reason: 'adultRequired',
        playerIds: [4]
      })
    ]
    let calls = 0
    let opened = false
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async () => {
          if (calls < failures.length) throw failures[calls++]
          return { ...conversation, title: null }
        }
      },
      chat => {
        expect(chat.title).equals('')
        opened = true
      }
    )
    for (const ignored of failures) {
      expect(ignored).not.equals(undefined)
      await settle(() => {
        message()!.click()
      })
      expect(document.querySelector('[role="alert"]')).not.equals(null)
      expect(message()!.getAttribute('aria-disabled')).not.equals('true')
    }
    await settle(() => {
      message()!.click()
    })
    expect(opened).equals(true)
    expect(alert()).equals(null)
  })

  it('ignores old eligibility and creation after changing people or leaving', async function () {
    const lookup = deferred<'direct' | 'proxies' | null>()
    await render({ dmReach: async () => await lookup.promise })
    await render({ dmReach: async () => null }, undefined, 'usr_other')
    await settle(() => {
      lookup.resolve('direct')
    })
    expect(message()).equals(null)
    for (const reject of [false, true]) {
      const created = deferred<ChatConversation>()
      let opened = false
      await render(
        {
          dmReach: async () => 'direct',
          createDm: async () => await created.promise
        },
        () => {
          opened = true
        }
      )
      await settle(() => {
        message()!.click()
      })
      await settle(() => root?.unmount())
      root = undefined
      await settle(() => {
        if (reject) created.reject(new Error('offline'))
        else created.resolve(conversation)
      })
      expect(opened).equals(false)
    }
  })

  it('lets the user include a required adult or cancel the choice', async function () {
    const calls: string[][] = []
    let opened = false
    let adultFailure = true
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async ids => {
          calls.push(ids)
          if (ids.length === 1)
            throw new HttpError('forbidden', 'Include an adult', {
              reason: 'adultRequired',
              playerIds: [person.userId]
            })
          if (adultFailure) {
            adultFailure = false
            throw new Error('offline')
          }
          return conversation
        },
        includedAdults: async () => [
          { userId: 'usr_adult', shortName: 'Aaron J', label: 'Guardian' }
        ]
      },
      () => {
        opened = true
      }
    )
    const clickText = (text: string): void => {
      const target = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === text)
      expect(target, text).not.equals(undefined)
      target!.click()
    }
    await settle(() => {
      message()!.click()
    })
    await settle()
    expect(words()).contains('Aaron J')
    await settle(() => {
      clickText('Cancel')
    })
    expect(words()).not.contains('Aaron J')
    await settle(() => {
      message()!.click()
    })
    await settle()
    await settle(() => {
      clickText('Aaron JGuardian')
    })
    await settle(() => {
      clickText('Start with them')
    })
    expect(opened).equals(false)
    expect(words()).not.contains('Aaron J')
    expect(document.querySelector('[role="alert"]')).not.equals(null)
    await settle(() => {
      message()!.click()
    })
    await settle()
    await settle(() => {
      clickText('Aaron JGuardian')
    })
    await settle(() => {
      clickText('Start with them')
    })
    expect(calls.at(-1)).deep.equals([person.userId, 'usr_adult'])
    expect(opened).equals(true)
  })

  it('puts an adult taken back out of reach at once, and leaves the others and the rows as they were', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const players = [person.userId]
    const client: Pick<TeamStationClient, 'includedAdults'> = {
      includedAdults: async (_players, asked) =>
        asked === ''
          ? [
              { userId: 'usr_one', shortName: 'Aaron J', label: 'Guardian' },
              { userId: 'usr_two', shortName: 'Yogi B', label: 'Coach' }
            ]
          : []
    }
    await settle(() => {
      root!.render(
        <ThemeProvider>
          <IncludeAdultSheet
            client={client}
            playerIds={players}
            onSubmit={() => undefined}
            onClose={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await settle()
    const buttons = (label: string): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>(
        `[role="button"][aria-label="${label}"]`
      )
    ]
    const [aaron] = buttons('Include Aaron J')
    const [yogi] = buttons('Include Yogi B')
    expect([aaron, yogi]).not.includes(undefined)
    await settle(() => {
      aaron.click()
      yogi.click()
    })
    await motionSettled()
    // The rows are the ones that were pressed; each pick has a chip as well.
    expect(aaron.isConnected).equals(true)
    expect(aaron.getAttribute('aria-label')).equals('Do not include Aaron J')
    const chip = buttons('Do not include Aaron J').find(node => node !== aaron)!
    await settle(() => {
      chip.click()
    })
    const inReach = (label: string): HTMLElement[] =>
      buttons(label).filter(node => !isLeaving(node))
    expect(inReach('Do not include Aaron J')).not.includes(chip)
    expect(inReach('Do not include Yogi B')).length(2)
    await motionSettled()
    expect(chip.isConnected).equals(false)
    expect(inReach('Include Aaron J')).deep.equals([aaron])
    expect(inReach('Do not include Yogi B')).includes(yogi)
  })

  for (const blocked of [false, true])
    it(`draws Message ${blocked ? 'under 13 and makes no DM past the notice' : 'before the age sheet and makes no DM until it is agreed to'}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const record = chatAgeRecord()
      const made: string[][] = []
      const opened: string[] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access={blocked ? 'blocked' : 'ask'} record={record}>
              <PersonMessageButton
                name="Mike T"
                client={client}
                userId={person.userId}
                onOpenChat={chat => {
                  opened.push(chat.id)
                }}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
      expect(message()).not.equals(null)
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).not.equals(null)
      if (blocked) {
        expect(words()).includes('Chat Is for Ages 13 and Up')
        expect(agree()).equals(null)
        await settle(() => {
          ok()!.click()
        })
        expect(sheet()).equals(null)
        expect(made).deep.equals([])
        return
      }
      expect(words()).includes('Your Age')
      await settle(() => {
        decline()!.click()
      })
      expect(sheet()).equals(null)
      expect(made).deep.equals([])
      expect(record.answers).deep.equals([])
      // Asked again on the next press.
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).not.equals(null)
      await settle(() => {
        agree()!.click()
      })
      expect(record.answers).deep.equals([{ adult: true }])
      expect(sheet()).equals(null)
      expect(made).deep.equals([[person.userId]])
      expect(opened).deep.equals(['cnv_direct'])
      // Agreed once: the next press goes straight to the DM.
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).equals(null)
      expect(made.length).equals(2)
    })

  for (const settled of ['allowed', 'ask'] as const)
    it(`holds a press made while the age answer is pending, then acts when it is ${settled}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const made: string[][] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      const page = (
        access: 'pending' | 'allowed' | 'ask'
      ): React.ReactElement => (
        <ThemeProvider>
          <TestChatAge access={access}>
            <PersonMessageButton
              name="Mike T"
              client={client}
              userId={person.userId}
              onOpenChat={() => undefined}
            />
          </TestChatAge>
        </ThemeProvider>
      )
      await settle(() => {
        root!.render(page('pending'))
      })
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).equals(null)
      expect(made).deep.equals([])
      expect(message()!.getAttribute('aria-disabled')).equals('true')
      await settle(() => {
        root!.render(page(settled))
      })
      if (settled === 'allowed') {
        expect(made).deep.equals([[person.userId]])
        expect(sheet()).equals(null)
      } else {
        expect(made).deep.equals([])
        expect(sheet()).not.equals(null)
        // Closed, so the shared teardown finds no sheet to take down.
        await settle(() => {
          decline()!.click()
        })
        expect(sheet()).equals(null)
      }
    })

  for (const settled of ['allowed', 'ask'] as const)
    it(`drops a press held while pending once its screen is covered, doing nothing when it is ${settled}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const made: string[][] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      const page = (
        access: 'pending' | 'allowed' | 'ask',
        shown: boolean
      ): React.ReactElement => (
        <ThemeProvider>
          <TestChatAge access={access}>
            <SceneShownProvider value={shown}>
              <PersonMessageButton
                name="Mike T"
                client={client}
                userId={person.userId}
                onOpenChat={() => undefined}
              />
            </SceneShownProvider>
          </TestChatAge>
        </ThemeProvider>
      )
      await settle(() => {
        root!.render(page('pending', true))
      })
      await settle(() => {
        message()!.click()
      })
      // A frame pushed over the person page while the answer is pending.
      await settle(() => {
        root!.render(page('pending', false))
      })
      await settle(() => {
        root!.render(page(settled, false))
      })
      await settle(() => {
        root!.render(page(settled, true))
      })
      expect(made).deep.equals([])
      expect(sheet()).equals(null)
      expect(message()!.getAttribute('aria-disabled')).not.equals('true')
    })

  describe('beside a slug', function () {
    const draw = async (
      client: Partial<TeamStationClient>,
      props: Partial<React.ComponentProps<typeof PersonMessageButton>> = {},
      viewer = 'usr_viewer'
    ): Promise<void> => {
      if (root == null) {
        const host = document.createElement('div')
        document.body.append(host)
        root = createRoot(host)
      }
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access="allowed" userId={viewer}>
              <PersonMessageButton
                name="Mike T"
                client={client as TeamStationClient}
                userId={person.userId}
                beside={{ slug: 'miket-0a1b2c3d' }}
                onOpenChat={() => undefined}
                {...props}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
    }
    const slugged = [
      {
        slug: 'miket-0a1b2c3d',
        copy: 'Copy the slug of Mike T',
        first: 'copy'
      }
    ]

    it('keeps the pill’s room before the reach answers, and after it answers nobody', async () => {
      const lookup = deferred<'direct' | 'proxies' | null>()
      await draw({ dmReach: async () => await lookup.promise })
      const [line, room] = [row(), pillRoom()]
      expect(line!.lastElementChild).equals(room)
      expect(message()).equals(null)
      expect(heroSlugLines()).deep.equals(slugged)
      await settle(() => {
        lookup.resolve(null)
      })
      expect(row()).equals(line)
      expect(pillRoom()).equals(room)
      expect(message()).equals(null)
      // Out of reach as well as out of sight.
      expect(room!.firstElementChild!.getAttribute('aria-hidden')).equals(
        'true'
      )
    })

    it('puts the pill in that room, moving nothing', async () => {
      const lookup = deferred<'direct' | 'proxies' | null>()
      await draw({ dmReach: async () => await lookup.promise })
      const [line, room] = [row(), pillRoom()]
      await settle(() => {
        lookup.resolve('direct')
      })
      expect(pillRoom()).equals(room)
      expect(room!.contains(message())).equals(true)
      expect(row()).equals(line)
      expect(heroSlugLines()).deep.equals(slugged)
    })

    it('asks for nobody’s reach while the person is still being read', async () => {
      const asked: string[] = []
      const client = {
        dmReach: async (id: string) => {
          asked.push(id)
          return 'direct' as const
        }
      }
      await draw(client, { reading: true, beside: { room: true } })
      expect(asked).deep.equals([])
      expect(message()).equals(null)
      expect(pillRoom()).not.equals(null)
      const line = row()
      await draw(client, { reading: false })
      expect(asked).deep.equals([person.userId])
      expect(row()).equals(line)
      expect(message()).not.equals(null)
      expect(heroSlugLines()).deep.equals(slugged)
    })

    it('has no pill, nor room for one, on the reader’s own page', async () => {
      await draw({ dmReach: async () => null }, {}, person.userId)
      expect(row()).equals(null)
      expect(pillRoom()).equals(null)
      expect(message()).equals(null)
      expect(heroSlugLines()).deep.equals(slugged)
    })

    it('says a refused start above the row, which keeps its children', async () => {
      await draw({
        dmReach: async () => 'direct',
        createDm: async () => {
          throw new Error('offline')
        }
      })
      const children = [...row()!.children]
      await settle(() => {
        message()!.click()
      })
      expect(alert()!.textContent).equals(
        'The conversation could not be started.'
      )
      expect(
        alert()!.compareDocumentPosition(row()!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      expect([...row()!.children]).deep.equals(children)
      expect(message()).not.equals(null)
      expect(heroSlugLines()).deep.equals(slugged)
    })
  })

  describe('for somebody with no age on file', function () {
    const draw = async (
      client: TeamStationClient,
      userId: string,
      record = chatAgeRecord(),
      opened: string[] = []
    ): Promise<void> => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access="ask" userId="usr_viewer" record={record}>
              <PersonMessageButton
                name="Mike T"
                client={client}
                userId={userId}
                onOpenChat={chat => {
                  opened.push(chat.id)
                }}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
    }

    it('reads no reach until an answer, then opens the DM', async () => {
      const lookups: string[] = []
      const made: string[][] = []
      const opened: string[] = []
      const client = {
        dmReach: async (userId: string) => {
          lookups.push(userId)
          return 'direct'
        },
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await draw(client, person.userId, chatAgeRecord(), opened)
      expect(message()).not.equals(null)
      expect(lookups).deep.equals([])
      await settle(() => {
        message()!.click()
      })
      await settle(() => {
        agree()!.click()
      })
      expect(lookups).includes(person.userId)
      expect(made).deep.equals([[person.userId]])
      expect(opened).deep.equals(['cnv_direct'])
    })

    it('draws nothing on their own page', async () => {
      const client = {
        dmReach: async () => 'direct'
      } as unknown as TeamStationClient
      await draw(client, 'usr_viewer')
      expect(message()).equals(null)
    })

    it('says so after an answer when this person is nobody they may message', async () => {
      const made: string[][] = []
      const client = {
        dmReach: async () => null,
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await draw(client, person.userId)
      await settle(() => {
        message()!.click()
      })
      await settle(() => {
        agree()!.click()
      })
      expect(made).deep.equals([])
      expect(message()).equals(null)
      expect(alert()!.textContent).equals('You can’t message this person.')
      // Said above the row, which keeps the pill's room.
      expect(
        alert()!.compareDocumentPosition(row()!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      expect(pillRoom()).not.equals(null)
    })
  })

  it('reads the reach again once chat is allowed, after a refusal while the age was pending', async () => {
    const lookups: string[] = []
    let ageOnFile = false
    const client = {
      dmReach: async (userId: string) => {
        lookups.push(userId)
        // The server refuses a reach until the viewer's age is on file.
        if (!ageOnFile) throw new Error('ageRequired')
        return 'direct'
      }
    } as unknown as TeamStationClient
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const page = (access: 'pending' | 'allowed'): React.ReactElement => (
      <ThemeProvider>
        <TestChatAge access={access} userId="usr_viewer">
          <PersonMessageButton
            name="Mike T"
            client={client}
            userId={person.userId}
            onOpenChat={() => undefined}
          />
        </TestChatAge>
      </ThemeProvider>
    )
    await settle(() => {
      root!.render(page('pending'))
    })
    expect(lookups).deep.equals([person.userId])
    expect(message()).equals(null)
    // An iPhone's age reaches the server: the reach is read again, and the
    // pill shows.
    ageOnFile = true
    await settle(() => {
      root!.render(page('allowed'))
    })
    expect(lookups).deep.equals([person.userId, person.userId])
    expect(message()).not.equals(null)
  })

  it('withdraws its sheet when the button goes', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const client = {
      dmReach: async () => 'direct'
    } as unknown as TeamStationClient
    const page = (shown: boolean): React.ReactElement => (
      <ThemeProvider>
        <TestChatAge access="ask">
          {shown && (
            <PersonMessageButton
              name="Mike T"
              client={client}
              userId={person.userId}
              onOpenChat={() => undefined}
            />
          )}
        </TestChatAge>
      </ThemeProvider>
    )
    await settle(() => {
      root!.render(page(true))
    })
    await settle(() => {
      message()!.click()
    })
    expect(sheet()).not.equals(null)
    await settle(() => {
      root!.render(page(false))
    })
    expect(sheet()).equals(null)
  })
})
