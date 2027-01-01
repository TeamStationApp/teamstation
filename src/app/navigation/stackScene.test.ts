import { expect } from 'chai'

import type { Pushed } from '../App'
import {
  CHAT_WORKSPACE_KEY,
  chatSceneKey,
  type ChatSceneKeys,
  crossedChatScenes,
  inChatWorkspace,
  keepOpenedAs,
  presentationOf,
  screenIdentity as identityOf
} from './screenIdentity'
import {
  frameKey,
  rootKey,
  type StackScene,
  swipeCompletes,
  systemBackPops,
  transitionOf
} from './stackScene'

function scene(
  key: string,
  options: Partial<Omit<StackScene, 'key'>> = {}
): StackScene {
  return {
    key,
    group: 'home',
    depth: 1,
    presentation: 'push',
    immersive: false,
    node: null,
    ...options
  }
}

describe('stack transitions (U1)', function () {
  it('follows a forward intent with the incoming presentation', function () {
    expect(
      transitionOf(scene('a'), scene('b', { presentation: 'cover' }), 'forward')
    ).deep.equals({ kind: 'forward', presentation: 'cover' })
    expect(transitionOf(scene('a'), scene('b'), 'forward')).deep.equals({
      kind: 'forward',
      presentation: 'push'
    })
  })

  it('follows a back intent with the outgoing presentation', function () {
    expect(
      transitionOf(scene('a', { presentation: 'cover' }), scene('b'), 'back')
    ).deep.equals({ kind: 'back', presentation: 'cover' })
    expect(transitionOf(scene('a'), scene('b'), 'back')).deep.equals({
      kind: 'back',
      presentation: 'push'
    })
  })

  it('does not move for intent none, the same key or nothing before', function () {
    expect(transitionOf(scene('a'), scene('b'), 'none')).deep.equals({
      kind: 'none'
    })
    expect(transitionOf(scene('a'), scene('a'), 'forward')).deep.equals({
      kind: 'none'
    })
    expect(transitionOf(undefined, scene('a'), 'forward')).deep.equals({
      kind: 'none'
    })
  })

  it('infers an unlabelled move within one tab only', function () {
    const shallow = scene('a', { depth: 1 })
    const deep = scene('b', { depth: 2 })
    expect(transitionOf(shallow, deep, undefined).kind).equals('forward')
    expect(transitionOf(deep, shallow, undefined).kind).equals('back')
    expect(
      transitionOf(shallow, scene('c', { depth: 1 }), undefined).kind
    ).equals('none')
    expect(
      transitionOf(
        shallow,
        scene('d', { group: 'schedule', depth: 2 }),
        undefined
      ).kind
    ).equals('none')
  })

  it('goes back across tabs when the intent says so', function () {
    // Schedule's game, then browser Back onto Home.
    expect(
      transitionOf(
        scene('schedule:game', { group: 'schedule', depth: 1 }),
        scene('home:root', { group: 'home', depth: 0 }),
        'back'
      )
    ).deep.equals({ kind: 'back', presentation: 'push' })
  })
})

describe('stack scene keys (U1)', function () {
  const team = (id: string, tab?: string): Pushed => ({
    name: 'team',
    team: {
      id,
      name: 'Hawks',
      shortName: null,
      logoPath: null,
      logoUrl: null,
      record: null,
      divisionCategory: 'unscheduled',
      canViewPrivate: true,
      kind: 'full'
    },
    tab
  })
  const game = (
    gameId: string,
    extra: { videoId?: string; at?: number; angles?: string[] } = {}
  ): Pushed => ({ name: 'game', gameId, title: 'A game', ...extra })
  const key = (group: string, frames: Pushed[], index: number): string =>
    frameKey(group, frames, index, identityOf)

  it('ignores what changes in place', function () {
    expect(identityOf(team('t1'))).equals(identityOf(team('t1', 'stats')))
    expect(identityOf(game('g1'))).equals(
      identityOf(game('g1', { videoId: 'v', at: 42, angles: ['v'] }))
    )
    expect(identityOf(team('t1'))).not.equals(identityOf(team('t2')))
    expect(identityOf(game('g1'))).not.equals(identityOf(team('g1')))
  })

  it('covers with the scorer and Add Player, and pushes the rest', function () {
    expect(presentationOf({ name: 'scoreGame', gameId: 'g' })).equals('cover')
    expect(
      presentationOf({ name: 'teamAddPlayer', kind: 'team', id: 't' })
    ).equals('cover')
    expect(
      presentationOf({ name: 'teamCreatePlayer', kind: 'team', id: 't' })
    ).equals('push')
    expect(presentationOf(undefined)).equals('push')
  })

  it('tells Coach Game teams apart and nothing else by team id', function () {
    expect(
      identityOf({ name: 'coachGame', gameId: 'g', teamId: 'a' })
    ).not.equals(identityOf({ name: 'coachGame', gameId: 'g', teamId: 'b' }))
    const player = (teamId: string): Pushed => ({
      name: 'player',
      userId: '1',
      title: 'Alex',
      teamId
    })
    expect(identityOf(player('a'))).equals(identityOf(player('b')))
  })

  it('tells a song on one team from the same player’s on another', function () {
    const song = (teamId: string): Pushed => ({
      name: 'walkUpSong',
      teamId,
      userId: '1',
      playerName: 'Alex',
      song: null
    })
    expect(identityOf(song('a'))).not.equals(identityOf(song('b')))
    // A team's roster forms are that team's: another's is another screen.
    for (const name of ['teamCreatePlayer', 'teamAddPlayer'] as const)
      expect(identityOf({ name, kind: 'team', id: 'a' })).not.equals(
        identityOf({ name, kind: 'team', id: 'b' })
      )
  })

  it('tells two venues and two of a venue’s fields apart', function () {
    expect(identityOf({ name: 'venue', venueId: 'a' })).not.equals(
      identityOf({ name: 'venue', venueId: 'b' })
    )
    expect(
      identityOf({ name: 'venueField', venueId: 'a', fieldId: '1' })
    ).not.equals(identityOf({ name: 'venueField', venueId: 'a', fieldId: '2' }))
  })

  it('tells two divisions’ Playing Time Rules apart', function () {
    expect(
      identityOf({ name: 'playingTimeRules', kind: 'division', id: 'a' })
    ).not.equals(
      identityOf({ name: 'playingTimeRules', kind: 'division', id: 'b' })
    )
  })

  it('counts only the run of one screen directly below', function () {
    const twice = [team('t1'), team('t1', 'stats')]
    expect(key('home', twice, 0)).not.equals(key('home', twice, 1))
    expect(key('home', twice, 1)).match(/#1$/)
    const apart = [game('g1'), team('t1'), game('g1')]
    expect(key('home', apart, 0)).equals(key('home', apart, 2))
    expect(key('home', apart, 2)).match(/#0$/)
    expect(key('home', [game('g1')], 0)).equals(key('home', apart, 2))
  })

  it('names the root and the tab', function () {
    expect(rootKey('schedule')).equals('schedule:root')
    expect(key('videos', [team('t1')], 0)).match(/^videos:team:t1/)
  })
})

describe('stack swipe release (U2)', function () {
  it('completes past half way', function () {
    expect(swipeCompletes(250, 0, 400)).equals(true)
  })
  it('completes a short rightward fling', function () {
    expect(swipeCompletes(60, 800, 400)).equals(true)
  })
  it('springs back short and slow', function () {
    expect(swipeCompletes(150, 100, 400)).equals(false)
    expect(swipeCompletes(0, 900, 400)).equals(false)
  })
  it('springs back on a leftward fling past half way', function () {
    expect(swipeCompletes(300, -400, 400)).equals(false)
  })
})

describe('the system Back gate (U22)', function () {
  it('drags only when the history lands on the frame beneath', function () {
    expect(systemBackPops('/', '/')).equals(true)
    expect(systemBackPops('/teams/t1?tab=team', '/teams/t1?tab=team')).equals(
      true
    )
    // Stats pill, then Back: the history walks to the team's other pill.
    expect(systemBackPops('/teams/t1', '/')).equals(false)
    expect(systemBackPops('/teams/t1', '/teams/t1?tab=team')).equals(false)
    // A tab switch: the previous entry is on another tab.
    expect(systemBackPops('/schedule', '/')).equals(false)
    expect(systemBackPops(undefined, '/')).equals(false)
  })
})

describe('the chat workspace scene', function () {
  const conversation = (id: string): Pushed => ({
    name: 'conversation',
    conversationId: id,
    title: id
  })

  it('is one scene for the chat list and its chats when they stand side by side', function () {
    // The list, chat A and chat B are the same screen.
    expect(inChatWorkspace('chat', undefined, true)).equals(true)
    expect(inChatWorkspace('chat', conversation('a'), true)).equals(true)
    expect(inChatWorkspace('home', conversation('b'), true)).equals(true)
    // Not another tab's root, nor another chat screen.
    expect(inChatWorkspace('home', undefined, true)).equals(false)
    expect(inChatWorkspace('chat', { name: 'chatNew' }, true)).equals(false)
  })

  it('pushes a chat over the list like any other screen when narrower', function () {
    expect(inChatWorkspace('chat', undefined, false)).equals(false)
    expect(inChatWorkspace('chat', conversation('a'), false)).equals(false)
  })

  describe('as the width crosses', function () {
    const own = (id: string): string => `chat:conversation:${id}#0`
    const keyOf = (keys: ChatSceneKeys, id?: string): string =>
      id == null
        ? chatSceneKey(keys, 'chat', undefined, 'chat:root')
        : chatSceneKey(keys, 'chat', conversation(id), own(id))
    const cross = (keys: ChatSceneKeys, id?: string): ChatSceneKeys =>
      id == null
        ? crossedChatScenes(keys, 'chat', undefined, 'chat:root')
        : crossedChatScenes(keys, 'chat', conversation(id), own(id))

    it('keeps the chat on top the scene it was, there and back', function () {
      for (const wide of [false, true]) {
        const first: ChatSceneKeys = { wide }
        const key = keyOf(first, 'a')
        const turned = cross(first, 'a')
        expect(keyOf(turned, 'a')).equals(key)
        expect(keyOf(cross(turned, 'a'), 'a')).equals(key)
      }
    })

    it('draws the list and every chat as that one scene while it is wide', function () {
      const wide = cross({ wide: false }, 'a')
      expect(keyOf(wide)).equals(own('a'))
      expect(keyOf(wide, 'b')).equals(own('a'))
    })

    it('gives two chats two keys once it is narrow again, whichever was picked', function () {
      const narrow = cross(cross({ wide: false }, 'a'), 'b')
      expect(keyOf(narrow, 'b')).equals(own('a'))
      expect(keyOf(narrow, 'a')).not.equals(keyOf(narrow, 'b'))
      expect(keyOf(narrow, 'c')).equals(own('c'))
      expect(keyOf(narrow)).equals('chat:root')
      // The one given another key keeps that through the next turn.
      const again = cross(narrow, 'a')
      expect(keyOf(again, 'a')).equals(keyOf(narrow, 'a'))
    })

    it('begins anew where no chat is on top', function () {
      const wide = cross(cross({ wide: true }, 'a'))
      expect(wide).deep.equals({ wide: true, kept: undefined })
      expect(keyOf(wide, 'a')).equals(CHAT_WORKSPACE_KEY)
    })
  })
})

describe('a venue registered from its place’s own screen', function () {
  const opened: Pushed = {
    name: 'venue',
    venueId: 'ven_1',
    leagueId: 'lea_1',
    openedAs: 'example-park'
  }

  it('is still that screen, and another from the same venue opened by its id or as another place', function () {
    const place = identityOf({ name: 'venuePlace', placeId: 'example-park' })
    expect(identityOf(opened)).equals(place)
    expect(identityOf({ name: 'venue', venueId: 'ven_1' })).not.equals(place)
    expect(identityOf({ ...opened, openedAs: 'other-park' })).not.equals(place)
  })

  it('keeps the place it was opened as through a stack rebuilt from an address, for the same venue only', function () {
    const field: Pushed = {
      name: 'venueField',
      venueId: 'ven_1',
      fieldId: 'fld_1'
    }
    const venue: Pushed = { name: 'venue', venueId: 'ven_1' }
    const other: Pushed = { name: 'venue', venueId: 'ven_2' }
    expect(keepOpenedAs([opened, field], [other, venue, field])).deep.equals([
      other,
      { ...venue, openedAs: 'example-park' },
      field
    ])
    expect(keepOpenedAs([venue], [venue])).deep.equals([venue])
  })

  it('is told from the same venue opened again over its field, by the screen the address names', function () {
    const field: Pushed = {
      name: 'venueField',
      venueId: 'ven_1',
      fieldId: 'fld_1'
    }
    const again: Pushed = { name: 'venue', venueId: 'ven_1' }
    const over: Pushed = { ...field, fieldId: 'fld_2' }
    const kept = { ...again, openedAs: 'example-park' }
    // Back to the field, over the first; and what is under it, if anything.
    expect(keepOpenedAs([opened, field, again], [again, field])).deep.equals([
      kept,
      field
    ])
    expect(
      keepOpenedAs(
        [{ name: 'notifications' }, opened, field, again, over],
        [again, field]
      )
    ).deep.equals([kept, field])
    // Back to the later one, and to a field held over it, it stays as it was.
    expect(keepOpenedAs([opened, field, again, over], [again])).deep.equals([
      again
    ])
    expect(
      keepOpenedAs([opened, field, again, over], [again, over])
    ).deep.equals([again, over])
    // A screen not held yet, as Forward brings: over the last one held.
    expect(keepOpenedAs([opened], [again, field])).deep.equals([kept, field])
    expect(keepOpenedAs([opened], [])).deep.equals([])
  })
})
