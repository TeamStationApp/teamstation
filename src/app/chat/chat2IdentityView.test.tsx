import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asChatDmPerson } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { GroupEmblem } from '../components/GroupEmblem'
import { ThemeProvider } from '../theme/ThemeContext'
import { ChatAvatar } from './ChatAvatar'
import { conversationIdentity } from './chatIdentityModel'
import { ChatListScreen } from './ChatListScreen'
import { chat } from './chatViews.test.helpers'
import type { ConversationListItem } from './engine/engine'

let root: Root | undefined
let host: HTMLElement | undefined
const originalImage = window.Image

async function render(element: React.ReactElement): Promise<HTMLElement> {
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  return host!
}

/** The background of each leaf drawing `letters`, in document order. */
function tileColours(node: HTMLElement, letters: string): string[] {
  return [...node.querySelectorAll<HTMLElement>('*')]
    .filter(n => n.children.length === 0 && n.textContent === letters)
    .map(n => getComputedStyle(n.parentElement!).backgroundColor)
}

describe('chat identity presentation', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    host = undefined
    window.Image = originalImage
  })

  it('draws a team, league and division chat on the tile the group has everywhere else', async function () {
    const cases = [
      {
        scope: { type: 'team' as const, id: 'tem_harbor' },
        name: 'Harbor Hawks',
        letters: 'HH',
        group: { kind: 'team' as const, id: 'tem_harbor' }
      },
      {
        scope: { type: 'league' as const, id: 'lea_harbor' },
        name: 'Harbor League',
        letters: 'HL',
        group: { kind: 'league' as const, id: 'lea_harbor' }
      },
      {
        scope: { type: 'division' as const, id: 'sea_autumn' },
        name: 'Autumn Ball',
        letters: 'AB',
        group: {
          kind: 'division' as const,
          id: 'sea_autumn',
          leagueId: 'lea_harbor'
        }
      }
    ]
    for (const each of cases) {
      const identity = conversationIdentity(
        chat({
          kind:
            each.scope.type === 'division' ? 'divisionStaff' : 'teamMembers',
          scope: each.scope,
          avatarName: each.name,
          avatarUrl: null,
          leagueId: each.scope.type === 'division' ? 'lea_harbor' : null
        })
      )
      const node = await render(
        <>
          <ChatAvatar identity={identity} size={2.5} />
          <GroupEmblem {...each.group} name={each.name} />
        </>
      )
      const [chatTile, groupTile] = tileColours(node, each.letters)
      expect(chatTile, each.name).equals(groupTile)
      expect(chatTile).not.equals('rgba(0, 0, 0, 0)')
    }
  })

  it('draws shared rounded tiles and a deterministic composite for several current participants', async function () {
    for (const count of [1, 2, 3, 5]) {
      const people = Array.from({ length: count }, (_, index) =>
        asChatDmPerson({
          userId: userIdOfGumbo(index + 1),
          shortName: index % 2 === 0 ? 'Aaron Judge' : 'Mookie Betts',
          left: false
        })
      )
      const identity = conversationIdentity(
        chat({ kind: 'dm', scope: null, people })
      )
      const node = await render(<ChatAvatar identity={identity} size={3} />)
      const avatar = node.querySelector<HTMLElement>(
        '[data-testid="chat-avatar"]'
      )!
      expect(avatar.style.width).equals('48px')
      expect(avatar.style.height).equals('48px')
      expect(getComputedStyle(avatar).overflowX).equals('hidden')
      expect(getComputedStyle(avatar).overflowY).equals('hidden')
      expect(avatar.getAttribute('aria-label')).equals(identity.label)
      expect(avatar.children.length).equals(Math.min(count, 4))
      const tile = avatar.firstElementChild!.firstElementChild as HTMLElement
      expect(tile.style.borderRadius).not.equals('9999px')
    }
  })

  it('falls back after an expired image and tries a renewed signed URL without navigation', async function () {
    const requests: Array<{
      src: string
      onerror: ((event: unknown) => void) | null
    }> = []
    window.Image = class {
      src = ''
      onerror: ((event: unknown) => void) | null = null
      onload: unknown
      constructor() {
        requests.push(this)
      }
    } as unknown as typeof Image
    const first = chat({
      scopeName: 'Harbor',
      avatarUrl: 'https://media.example.test/old.png'
    })
    await render(<ChatAvatar identity={conversationIdentity(first)} />)
    expect(requests.some(request => request.src === first.avatarUrl)).equals(
      true
    )
    await act(async () => {
      requests.find(request => request.src === first.avatarUrl)!.onerror?.({})
    })
    expect(host!.textContent).contains('HA')
    await render(
      <ChatAvatar
        identity={conversationIdentity({
          ...first,
          avatarUrl: 'https://media.example.test/renewed.png'
        })}
      />
    )
    expect(
      requests.some(request => request.src.endsWith('/renewed.png'))
    ).equals(true)
    expect(host!.textContent).not.contains('HA')
  })

  it('names each row by its title, visible preview and unread state for screen readers', async function () {
    const list: ConversationListItem[] = [
      chat({ id: 'news', lastSeq: 7, preview: 'Bring water', unread: 3 }),
      chat({
        id: 'marked',
        lastSeq: 2,
        preview: 'See you there',
        preferences: {
          pinned: false,
          muted: false,
          manualUnread: true,
          manualUnreadRevision: 1
        }
      }),
      chat({ id: 'quiet', lastSeq: 0 }),
      chat({ id: 'locked', locked: true, preview: 'Private text', unread: 1 })
    ]
    const node = await render(
      <ChatListScreen
        embedded
        narrow={false}
        engine={{
          refresh: async () => list,
          conversations: () => list,
          subscribe: () => () => {}
        }}
        onOpen={() => {}}
        onNewMessage={() => {}}
      />
    )
    const label = (id: string): string | null =>
      node
        .querySelector(`[data-testid="chat-conversation-${id}"]`)!
        .getAttribute('aria-label')
    const title = (id: string): string => list.find(c => c.id === id)!.title
    expect(label('news')).equals(title('news') + ', Bring water, 3 unread')
    expect(label('marked')).equals(
      title('marked') + ', See you there, Marked unread'
    )
    expect(label('quiet')).equals(title('quiet'))
    expect(label('locked')).equals(
      title('locked') + ', Locked message, 1 unread'
    )
  })

  it('uses one pair of row gutters, vertical overflow targets, text-inset separators and blank empty previews', async function () {
    const list: ConversationListItem[] = [
      chat({ id: 'empty', scopeName: 'Harbor', lastSeq: 0 }),
      chat({
        id: 'operations',
        scopeName: 'Orchard',
        lastSeq: 4,
        lastPostSeq: 0
      }),
      chat({ id: 'loading', lastSeq: 4 }),
      chat({ id: 'failed', lastSeq: 5, previewFailed: true }),
      chat({ id: 'locked', locked: true, preview: 'Private text' })
    ]
    const opened: string[] = []
    const node = await render(
      <ChatListScreen
        embedded
        narrow={false}
        engine={{
          refresh: async () => list,
          conversations: () => list,
          subscribe: () => () => {}
        }}
        onOpen={item => {
          opened.push(item.id)
        }}
        onNewMessage={() => {}}
      />
    )
    expect(node.textContent)
      .not.contains('No messages yet')
      .and.not.contains('Follow a team')
      .and.not.contains('Private text')
    expect(node.textContent)
      .contains('Loading latest message')
      .and.contains('Locked message')
    expect(
      node.querySelectorAll('[data-testid="chat-row-separator"]').length
    ).equals(list.length - 1)
    const buttons = [
      ...node.querySelectorAll<HTMLElement>(
        '[aria-label^="Conversation actions:"]'
      )
    ]
    expect(buttons.length).equals(list.length)
    for (const button of buttons) {
      expect(Number.parseFloat(getComputedStyle(button).minHeight)).at.least(44)
      expect(Number.parseFloat(getComputedStyle(button).width)).at.least(48)
      const dots = button.firstElementChild as HTMLElement
      expect(dots.children.length).equals(3)
      expect(getComputedStyle(dots).gap).not.equals('')
    }
    const row = node.querySelector<HTMLElement>(
      '[data-testid="chat-conversation-empty"]'
    )!
    const container = row.parentElement!
    expect(Number.parseFloat(container.style.paddingLeft)).at.least(16)
    expect(row.style.paddingLeft).equals('')
    await act(async () => {
      row.click()
    })
    expect(opened).deep.equals(['empty'])
    await act(async () => {
      buttons[0].click()
    })
    const menu = node.querySelector('[aria-label="Conversation actions"]')!
    expect(menu).not.equals(null)
    expect(
      [...menu.querySelectorAll('[role="button"],button')].some(
        control => control.textContent?.trim() === 'Pin'
      )
    ).equals(true)
  })

  /** The list drawn with `list`, and one row's parts as they are nested. */
  async function drawRows(list: ConversationListItem[]): Promise<
    (id: string) => {
      container: HTMLElement
      column: HTMLElement
      line: HTMLElement
      name: HTMLElement
      pill: HTMLElement | null
    }
  > {
    const node = await render(
      <ChatListScreen
        embedded
        narrow={false}
        engine={{
          refresh: async () => list,
          conversations: () => list,
          subscribe: () => () => {},
          loadPreview: async () => {}
        }}
        onOpen={() => {}}
        onNewMessage={() => {}}
      />
    )
    return id => {
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-conversation-${id}"]`
      )!
      const column = row.children[1] as HTMLElement
      const line = column.children[0] as HTMLElement
      return {
        container: row.parentElement!,
        column,
        line,
        name: line.children[0] as HTMLElement,
        pill: row.querySelector<HTMLElement>('[data-testid="chat-kind-pill"]')
      }
    }
  }

  it('stands the kind pill at the top right of its row, beside a name that is cut short before it', async function () {
    const parts = (
      await drawRows([
        chat({
          id: 'announcements',
          kind: 'divisionAnnouncements',
          scope: { type: 'division', id: 'sea_autumn' },
          scopeName: 'Autumn Ball',
          lastSeq: 0
        })
      ])
    )('announcements')
    const pill = parts.pill!
    expect(pill.textContent).equals('Division Announcements')
    // The column is as tall as the row's content and the line takes what
    // height is to spare, so the line's top is the row's.
    expect(getComputedStyle(parts.column).alignSelf).equals('stretch')
    const line = getComputedStyle(parts.line)
    expect(line.flexDirection).equals('row')
    expect(line.flexWrap).not.equals('wrap')
    expect(line.flexGrow).equals('1')
    expect(line.alignItems).equals('center')
    expect([...parts.line.children]).deep.equals([parts.name, pill])
    // The name fills the line up to the pill, which stands at its right end.
    const name = getComputedStyle(parts.name)
    expect(name.flexGrow).equals('1')
    expect(Number.parseFloat(name.flexBasis)).equals(0)
    expect(name.whiteSpace).equals('nowrap')
    expect(name.textOverflow).equals('ellipsis')
    const box = getComputedStyle(pill)
    expect(box.alignSelf).equals('flex-start')
    // A name with no width of its own to give is held to its least one, and
    // only then does the pill, on one line, give way.
    expect(name.minWidth).equals('60px')
    expect(box.flexShrink).equals('1')
    expect(Number.parseFloat(box.minWidth)).equals(0)
    const words = getComputedStyle(pill.firstElementChild!)
    expect(words.whiteSpace).equals('nowrap')
    expect(words.textOverflow).equals('ellipsis')
  })

  it('keeps the time, the count, the badges, Retry and the three dots out of the name and pill’s line', async function () {
    const everything = {
      lastSeq: 7,
      lastPostAt: '2027-04-01T17:00:00.000Z',
      unread: 3,
      closed: true,
      preferences: {
        pinned: false,
        muted: true,
        manualUnread: false,
        manualUnreadRevision: 0
      }
    }
    // A locked chat has no Retry, so two rows hold all of it between them.
    const row = await drawRows([
      chat({ id: 'locked', locked: true, ...everything }),
      chat({ id: 'failed', previewFailed: true, ...everything })
    ])
    for (const [id, badges] of [
      ['locked', ['Locked', 'Closed', 'Muted']],
      ['failed', ['Closed', 'Muted']]
    ] as const) {
      const { container, column, line, name, pill } = row(id)
      expect([...line.children], id).deep.equals([name, pill])
      const [, latest, below] = [...column.children] as HTMLElement[]
      const [time, count] = [...latest.children[1].children]
      expect(time.textContent, id).not.equals('')
      expect(count.getAttribute('aria-label'), id).equals('3 unread')
      expect(
        [...below.children].map(badge => badge.textContent),
        id
      ).deep.equals(badges)
      const dots = container.querySelector(
        '[aria-label^="Conversation actions:"]'
      )!
      expect(dots.parentElement, id).equals(container)
      const retry = container.querySelector(
        `[data-testid="chat-preview-retry-${id}"]`
      )
      if (id === 'failed') expect(retry!.parentElement).equals(container)
      else expect(retry).equals(null)
    }
  })

  it('gives a direct chat no kind pill, beside a team chat that has one', async function () {
    const row = await drawRows([
      chat({ id: 'team' }),
      chat({
        id: 'direct',
        kind: 'dm',
        scope: null,
        title: 'Aaron Judge',
        people: [
          asChatDmPerson({
            userId: userIdOfGumbo(1),
            shortName: 'Aaron Judge',
            left: false
          })
        ]
      })
    ])
    expect(row('team').pill!.textContent).equals('Team Members')
    const { line, name, pill } = row('direct')
    expect(pill).equals(null)
    expect([...line.children]).deep.equals([name])
  })
})
