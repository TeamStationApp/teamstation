import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  newDeviceKeys,
  newIdentityKey,
  newPukKey
} from '../../common/chatCrypto/keys'
import { newIdentityId } from '../../common/chatCrypto/messageIds'
import { userIdOfGumbo } from '../../common/userId'
import { TestChatAge } from '../../test/chatAgeTesting'
import { motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { useChatAge } from './AgeGate'
import { ChatLinks } from './ChatLinks'
import type { ChatEngine, ConversationListItem } from './engine/engine'
import {
  entityChats,
  entityPreviewLoader,
  linkedStart,
  umpireChatOf
} from './entityChats'
import { type ChatKeyRecord, newRecord } from './keyRecord'

const me = userIdOfGumbo(1)
function savedRecord(): ChatKeyRecord {
  const record = newRecord(me, 'cdv_demo', newDeviceKeys())
  record.identity = { id: newIdentityId(), keys: newIdentityKey() }
  record.puks = [{ generation: 1, keys: newPukKey() }]
  return record
}

const item = (
  extra: Partial<ConversationListItem> = {}
): ConversationListItem => ({
  id: 'cnv_staff',
  kind: 'teamStaff',
  title: 'Demo Staff',
  scope: { type: 'team', id: 'group_demo' },
  scopeName: 'Demo',
  lastSeq: 1,
  lastMessageAt: null,
  unread: 1,
  canPost: true,
  canModerate: false,
  locked: false,
  noHolder: false,
  closed: false,
  memberCount: 2,
  unverified: false,
  ...extra
})
let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

describe('entity chat scoped rows', () => {
  it('maps every accessible scoped group to its group-only label', () => {
    for (const [kind, type, label] of [
      ['leagueOrg', 'league', 'Org'],
      ['leagueUmpires', 'league', 'Umpires'],
      ['divisionStaff', 'division', 'Staff'],
      ['divisionAllStaff', 'division', 'All Staff'],
      ['divisionAnnouncements', 'division', 'Announcements'],
      ['teamStaff', 'team', 'Staff'],
      ['teamMembers', 'team', 'Members'],
      ['teamFans', 'team', 'Fans']
    ] as const) {
      const chat = item({ kind, scope: { type, id: 'group_demo' } })
      expect(entityChats([chat], { kind: type, id: 'group_demo' })).deep.equals(
        [{ id: chat.id, title: chat.title, label, preview: undefined }]
      )
    }
  })

  it('finds the league’s umpire chat under the server’s title, and no other', () => {
    const umpires = item({
      kind: 'leagueUmpires',
      title: 'QPLL Umpires',
      scope: { type: 'league', id: 'lea_qpll' }
    })
    const org = item({
      kind: 'leagueOrg',
      title: 'QPLL Org',
      scope: { type: 'league', id: 'lea_qpll' }
    })
    const elsewhere = item({
      kind: 'leagueUmpires',
      title: 'Harbor Umpires',
      scope: { type: 'league', id: 'lea_harbor' }
    })
    expect(umpireChatOf([org, elsewhere, umpires], 'lea_qpll')).deep.equals({
      id: umpires.id,
      title: 'QPLL Umpires'
    })
    expect(umpireChatOf([org, elsewhere], 'lea_qpll')).equals(undefined)
  })

  it('excludes DMs, unrelated groups and another scope with the same id', () => {
    expect(
      entityChats(
        [
          item({ kind: 'dm', scope: null }),
          item({ scope: { type: 'team', id: 'other' } }),
          item({ scope: { type: 'division', id: 'group_demo' } })
        ],
        { kind: 'team', id: 'group_demo' }
      )
    ).deep.equals([])
  })

  it('shows only nonempty authenticated latest-message previews', () => {
    const group = { kind: 'team', id: 'group_demo' } as const
    for (const extra of [
      {},
      { previewReadable: false },
      { locked: true, previewReadable: true },
      { unverified: true, previewReadable: true },
      { previewFailed: true, previewReadable: true },
      { preview: '', previewReadable: true },
      { preview: '  ', previewReadable: true },
      { preview: undefined, previewReadable: true }
    ])
      expect(
        entityChats(
          [item({ preview: 'Unreadable placeholder', ...extra })],
          group
        )[0].preview
      ).equals(undefined)
    expect(
      entityChats(
        [item({ preview: 'Practice at six', previewReadable: true })],
        group
      )[0].preview
    ).equals('Practice at six')
  })

  it('renders one shared card, chat icons, chevrons and only available subtitles', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const opened: string[] = []
    const requests: string[][] = []
    const chats = entityChats(
      [
        item({ preview: 'Practice at six', previewReadable: true }),
        item({ id: 'cnv_fans', kind: 'teamFans', locked: true })
      ],
      { kind: 'team', id: 'group_demo' }
    )
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ChatLinks
            chats={chats}
            onOpen={chat => opened.push(chat.id)}
            onLoadPreview={ids => requests.push(ids)}
          />
        </ThemeProvider>
      )
    })
    expect(
      document.querySelectorAll('[data-testid="entity-chat-list"]')
    ).length(1)
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="entity-chat-cnv"]'
      )
    ]
    expect(rows).length(2)
    expect(rows[0].textContent)
      .contains('Staff')
      .and.contains('Practice at six')
      .and.contains('chat')
      .and.contains('chevron_right')
    expect(rows[1].textContent)
      .contains('Fans')
      .and.not.contains('Practice at six')
    expect(document.body.textContent).not.contains('Demo Staff')
    await act(async () => {
      rows[1].click()
    })
    expect(opened).deep.equals(['cnv_fans'])
    expect(requests).deep.equals([['cnv_staff', 'cnv_fans']])
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ChatLinks chats={[]} />
        </ThemeProvider>
      )
    })
    // The list fades out as the sentence for none fades in.
    await motionSettled()
    expect(document.querySelector('[data-testid="entity-chat-list"]')).equals(
      null
    )
    expect(document.body.textContent).contains('No chats available.')
  })

  for (const access of ['ask', 'blocked', 'pending'] as const)
    it(`draws no rows and loads no previews while chat is ${access}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const requests: string[][] = []
      let answer: (() => Promise<unknown>) | undefined
      function Agree(): null {
        const age = useChatAge()
        answer = async () => await age.answer({ adult: true })
        return null
      }
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access={access}>
              <Agree />
              <ChatLinks
                chats={[{ id: 'cnv_staff', title: 'Staff' }]}
                onOpen={() => {}}
                onLoadPreview={ids => requests.push(ids)}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
      expect(document.querySelector('[data-testid="entity-chats"]')).equals(
        null
      )
      expect(requests).deep.equals([])
      // ChatLinks draws no sheet of its own; the screen asks for it.
      expect(document.querySelector('[data-testid="chat-age-sheet"]')).equals(
        null
      )
      await act(async () => {
        await answer?.()
      })
      expect(
        document.querySelector('[data-testid="entity-chat-list"]')
      ).not.equals(null)
      expect(requests).deep.equals([['cnv_staff']])
    })
})

type PreviewEngine = Pick<
  ChatEngine,
  'status' | 'start' | 'refresh' | 'loadPreview'
>

/** The previews over a start of their own. */
function previewsOf(
  engine: PreviewEngine,
  store: Parameters<typeof linkedStart>[1],
  userId: string,
  loadCore?: Parameters<typeof linkedStart>[3]
): (ids: string[]) => Promise<void> {
  return entityPreviewLoader(
    engine,
    linkedStart(engine, store, userId, loadCore)
  )
}

describe('entity chat preview restoration', () => {
  it('restores linked keys once and requests automatic previews without retrying failures', async () => {
    let starts = 0
    const reads: Array<[string, boolean | undefined]> = []
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async existingOnly => {
        expect(existingOnly).equals(true)
        starts++
        engine.status = 'ready'
        return 'ready' as const
      },
      loadPreview: async (id: string, retry?: boolean) => {
        reads.push([id, retry])
        throw new Error('offline')
      }
    }
    const load = previewsOf(
      engine,
      {
        load: async () => savedRecord()
      },
      me
    )
    await Promise.all([load(['one']), load(['two'])])
    await load(['one'])
    expect(starts).equals(1)
    expect(reads).deep.equals([
      ['one', false],
      ['two', false],
      ['one', false]
    ])
  })
  it('does not enrol missing, wrong-account, unreadable or unlinked keys', async () => {
    for (const record of [
      undefined,
      { ...savedRecord(), userId: userIdOfGumbo(2) },
      { ...savedRecord(), identity: undefined, puks: [] },
      { ...savedRecord(), puks: [] }
    ]) {
      let starts = 0
      const engine: PreviewEngine = {
        status: 'idle',
        refresh: async () => [],
        start: async () => {
          starts++
          return 'link' as const
        },
        loadPreview: async () => {
          throw new Error('must not load')
        }
      }
      let reads = 0
      const load = previewsOf(
        engine,
        {
          load: async () => {
            reads++
            return record
          }
        },
        me
      )
      await load(['one'])
      await load(['one'])
      expect(starts).equals(0)
      // No linked record is settled: the next preview does not read again.
      expect(reads).equals(1)
    }
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => {
        throw new Error('must not start')
      },
      loadPreview: async () => {
        throw new Error('must not load')
      }
    }
    const load = previewsOf(
      engine,
      {
        load: async () => {
          throw new Error('unreadable')
        }
      },
      me
    )
    await load(['one'])
    await load(['one'])
    await entityPreviewLoader(undefined, undefined)(['one'])
    await load([])
  })
  it('suppresses previews while linking and after a start failure', async () => {
    let attempts = 0
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => {
        attempts++
        throw new Error('offline')
      },
      loadPreview: async () => {
        throw new Error('must not load')
      }
    }
    const load = previewsOf(
      engine,
      {
        load: async () => savedRecord()
      },
      me
    )
    await load(['one'])
    await load(['one'])
    expect(attempts).equals(2)
    engine.status = 'link'
    await load(['one'])
  })
})

describe('entity chat unavailable crypto', () => {
  it('leaves titles visible without reading keys when crypto is unavailable', async () => {
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => {
        throw new Error('must not start')
      },
      loadPreview: async () => {
        throw new Error('must not load')
      }
    }
    await previewsOf(
      engine,
      {
        load: async () => {
          throw new Error('must not read keys')
        }
      },
      me,
      async () => ({ ready: false, reason: 'noWebAssembly' })
    )(['one'])
  })

  it('tries again after a core that is not ready or a rejected key read', async () => {
    let starts = 0
    let coreReady = false
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => {
        starts++
        engine.status = 'ready'
        return 'ready' as const
      },
      loadPreview: async () => undefined
    }
    const load = previewsOf(
      engine,
      { load: async () => savedRecord() },
      me,
      async () =>
        coreReady
          ? { ready: true }
          : { ready: false, reason: 'instantiateFailed' }
    )
    await load(['one'])
    expect(starts).equals(0)
    coreReady = true
    await load(['one'])
    expect(starts).equals(1)

    let reads = 0
    const engine2: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => {
        engine2.status = 'ready'
        return 'ready' as const
      },
      loadPreview: async () => undefined
    }
    const reading = previewsOf(
      engine2,
      {
        load: async () => {
          reads++
          if (reads === 1) throw new Error('Chat keys could not be opened')
          return savedRecord()
        }
      },
      me
    )
    await reading(['one'])
    await reading(['one'])
    expect(reads).equals(2)
  })
})

describe('the start of chat that never enrols', () => {
  it('is one for everything that waits on it, and none once chat is ready', async () => {
    let starts = 0
    let release: () => void = () => undefined
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => {
        throw new Error('must not read again')
      },
      start: async () => {
        starts++
        // Ready before the list and the blocks are read, as the engine is.
        engine.status = 'ready'
        await new Promise<void>(resolve => {
          release = resolve
        })
        return 'ready' as const
      },
      loadPreview: async () => undefined
    }
    const start = linkedStart(
      engine,
      { load: async () => savedRecord() },
      me,
      async () => ({ ready: true })
    )
    let ended = 0
    const waiting = [start(), start()].map(async each => {
      expect(await each).equals('ready')
      ended++
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    const third = start().then(() => ended++)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ended).equals(0)
    release()
    await Promise.all([...waiting, third])
    expect(await start()).equals('ready')
    expect(starts).equals(1)
  })

  it('reads the blocks again when the start failed after chat was ready', async () => {
    let refreshes = 0
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => {
        refreshes++
        if (refreshes === 1) throw new Error('offline')
        return []
      },
      start: async () => {
        engine.status = 'ready'
        throw new Error('offline')
      },
      loadPreview: async () => undefined
    }
    const start = linkedStart(
      engine,
      { load: async () => savedRecord() },
      me,
      async () => ({ ready: true })
    )
    for (let at = 0; at < 2; at++) {
      const failed = await start().catch((error: unknown) => error)
      expect(failed).instanceOf(Error)
    }
    expect(await start()).equals('ready')
    expect(await start()).equals('ready')
    expect(refreshes).equals(2)
  })

  it('is ready on a device linked after it was found without keys', async () => {
    const engine: PreviewEngine = {
      status: 'idle',
      refresh: async () => [],
      start: async () => 'link' as const,
      loadPreview: async () => undefined
    }
    const start = linkedStart(
      engine,
      { load: async () => undefined },
      me,
      async () => ({ ready: true })
    )
    expect(await start()).equals('unlinked')
    engine.status = 'ready'
    expect(await start()).equals('ready')
    // One whose keys were reset elsewhere says so itself.
    const reset = linkedStart(
      { ...engine, status: 'idle' },
      { load: async () => savedRecord() },
      me,
      async () => ({ ready: true })
    )
    expect(await reset()).equals('unlinked')
  })
})
