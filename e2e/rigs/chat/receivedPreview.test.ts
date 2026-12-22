import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import type { MaestroDevice } from '../../core/maestro'
import { BlockedError } from '../../core/result'
import { flattenPublicHierarchy } from '../chat2Maestro'
import {
  awayFromApp,
  browserInFront,
  chromeBarForm,
  oldPageCovered,
  openedTab
} from './receivedPreview'
import {
  appId,
  appScreen,
  blank,
  chromeFirstRun,
  chromeTab,
  type FixtureNode,
  otherBrowser
} from './receivedPreviewFixtures'

/**
 * The Samsung launcher's Edge panels handle, a window of its own over every
 * screen on the S23 (as in `android-browser-hierarchy-preview.json`).
 */
function edgePanelHandle(): FixtureNode {
  const launcher = 'com.sec.android.app.launcher:id/'
  return {
    id: 'android:id/content',
    children: [
      {
        id: launcher + 'root_container',
        children: [
          { id: launcher + 'out_touch_region_view' },
          { id: launcher + 'trigger_anim_container' },
          {
            id: launcher + 'trigger_container',
            text: 'Edge panels',
            children: [
              {
                id: launcher + 'trigger_view',
                text: 'Edge panels',
                children: [
                  { id: launcher + 'default_trigger' },
                  { id: launcher + 'default_trigger_stroke' }
                ]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** `tree` with the S23's Edge panels handle window beside it. */
function withEdgePanel(tree: FixtureNode): FixtureNode {
  return { children: [tree, edgePanelHandle()] }
}

const exact = (s: string): string =>
  '^' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'

const url = 'https://links.example.test/articles/one?ref=chat#top'
const marker = '/articles/one?ref=chat#top'
const title = 'Fixture article'

function front(
  tree: FixtureNode,
  opened: { url: string; shows: string } = { url, shows: title }
): ReturnType<typeof browserInFront> {
  return browserInFront(flattenPublicHierarchy(tree), appId, opened)
}

describe('browserInFront', function () {
  it('reads the form Chrome shows a URL in', function () {
    expect(chromeBarForm(url)).to.equal('links.example.test' + marker)
    expect(chromeBarForm('https://links.example.test:443/')).to.equal(
      'links.example.test'
    )
    expect(chromeBarForm('http://127.0.0.1:8123/page')).to.equal(
      '127.0.0.1:8123/page'
    )
  })

  it('a full Chrome tab with the page text is in front', function () {
    const tree = chromeTab('links.example.test', [{ text: title }])
    expect(front(tree).front).to.equal('in-front')
    expect(front(tree).detail).to.match(/page text/)
  })

  it('a full Chrome tab with no page text is in front on its URL bar', function () {
    const result = front(chromeTab('links.example.test' + marker))
    expect(result).to.deep.equal({
      front: 'in-front',
      detail: 'Chrome’s URL bar showing links.example.test' + marker
    })
  })

  it('a URL bar showing only the host is in front, a partial path is not', function () {
    expect(front(chromeTab('links.example.test')).front).to.equal('in-front')
    expect(front(chromeTab('links.example.test/')).front).to.equal('in-front')
    expect(
      front(chromeTab('https://links.example.test/articles/')).front
    ).to.equal('other')
  })

  it('a URL bar missing the fragment or the query is other', function () {
    expect(
      front(chromeTab('links.example.test/articles/one?ref=chat')).front
    ).to.equal('other')
    expect(
      front(chromeTab('links.example.test/articles/one#top')).front
    ).to.equal('other')
    expect(front(chromeTab('links.example.test/articles/one')).front).to.equal(
      'other'
    )
  })

  it('a title-only shows with no page text matches on the URL bar', function () {
    const result = front(chromeTab('links.example.test' + marker), {
      url,
      shows: title
    })
    expect(result.front).to.equal('in-front')
    expect(result.detail).to.match(/^Chrome’s URL bar/)
  })

  it('an anchored path shows matches on the URL bar, not on shows', function () {
    const result = front(chromeTab('links.example.test' + marker), {
      url,
      shows: exact(marker)
    })
    expect(result.front).to.equal('in-front')
    expect(result.detail).to.match(/^Chrome’s URL bar/)
  })

  it('keeps a non-default port and requires it', function () {
    const opened = { url: 'http://127.0.0.1:8123/page', shows: 'nothing' }
    expect(front(chromeTab('127.0.0.1:8123/page'), opened).front).to.equal(
      'in-front'
    )
    expect(front(chromeTab('127.0.0.1:8123'), opened).front).to.equal(
      'in-front'
    )
    expect(front(chromeTab('127.0.0.1'), opened).front).to.equal('other')
    expect(front(chromeTab('127.0.0.1/page'), opened).front).to.equal('other')
    expect(front(chromeTab('127.0.0.1:81'), opened).front).to.equal('other')
  })

  it('a URL bar showing another host is other', function () {
    expect(front(chromeTab('elsewhere.example.test/a'))).to.deep.equal({
      front: 'other',
      detail: 'Chrome’s URL bar showing elsewhere.example.test/a'
    })
    expect(front(chromeTab('links.example.test/articles/two')).front).to.equal(
      'other'
    )
    expect(front(chromeTab('links')).front).to.equal('other')
  })

  it('the app’s own screen is other, even showing the page text', function () {
    expect(front(appScreen).front).to.equal('other')
    expect(front(appScreen, { url, shows: 'A link' })).to.deep.equal({
      front: 'other',
      detail: 'the app’s own screen (' + appId + ')'
    })
  })

  it('another browser is other naming its package, in front with the page text', function () {
    expect(front(otherBrowser())).to.deep.equal({
      front: 'other',
      detail: 'another app, org.mozilla.firefox'
    })
    expect(front(otherBrowser([{ text: title }])).front).to.equal('in-front')
  })

  it('Chrome without its toolbar is other', function () {
    expect(front(chromeFirstRun)).to.deep.equal({
      front: 'other',
      detail: 'Chrome without its toolbar'
    })
  })

  it('Chrome’s toolbar with no URL bar and no page text is unreadable', function () {
    expect(front(chromeTab(undefined)).front).to.equal('unreadable')
  })

  it('an empty URL bar with no page text is unreadable', function () {
    expect(front(chromeTab('  ')).front).to.equal('unreadable')
  })

  it('a baseline package never names the app in front', function () {
    const nodes = flattenPublicHierarchy(withEdgePanel(otherBrowser()))
    const opened = { url, shows: title }
    expect(browserInFront(nodes, appId, opened).detail).to.equal(
      'another app, com.sec.android.app.launcher'
    )
    const baseline = new Set(['com.sec.android.app.launcher'])
    expect(browserInFront(nodes, appId, opened, baseline).detail).to.equal(
      'another app, org.mozilla.firefox'
    )
  })

  it('a hierarchy with no ids and no text is unreadable', function () {
    expect(front(blank).front).to.equal('unreadable')
    expect(front({ children: [{ text: 'Loading' }] }).front).to.equal('other')
  })
})

describe('awayFromApp', function () {
  const dir = mkdtempSync(join(tmpdir(), 'received-preview-'))
  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  function device(trees: FixtureNode[]): MaestroDevice & { reads: number } {
    const fake = {
      reads: 0,
      screenshot: async () => new Uint8Array(),
      state: async () => ({}),
      detach: async () => undefined,
      hierarchy: async () => trees[Math.min(fake.reads++, trees.length - 1)]
    }
    return fake
  }

  it('resolves once Chrome is in front and writes that hierarchy', async function () {
    const evidence = join(dir, 'in-front.json')
    const tab = chromeTab('links.example.test' + marker)
    const m = device([appScreen, appScreen, tab])
    await awayFromApp(
      m,
      appId,
      { url, shows: exact(marker) },
      { evidence, timeoutMs: 5000 }
    )
    expect(m.reads).to.equal(3)
    expect(JSON.parse(readFileSync(evidence, 'utf8'))).to.deep.equal(tab)
  })

  it('is Blocked when nothing is ever readable, having written the hierarchy', async function () {
    const evidence = join(dir, 'unreadable.json')
    const error = await awayFromApp(
      device([chromeTab(undefined)]),
      appId,
      { url, shows: title },
      { evidence, timeoutMs: 250 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.match(
      /^mason-gap:android-chrome-content: /
    )
    expect(JSON.parse(readFileSync(evidence, 'utf8'))).to.deep.equal(
      chromeTab(undefined)
    )
  })

  it('is Blocked when the browser that replaced the app stays unreadable', async function () {
    const error = await awayFromApp(
      device([appScreen, appScreen, chromeTab(undefined)]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'late.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(BlockedError)
  })

  it('is Blocked when an Edge panel transition frame precedes an unreadable Chrome', async function () {
    const error = await awayFromApp(
      device([
        withEdgePanel(appScreen),
        edgePanelHandle(),
        withEdgePanel(chromeTab(undefined))
      ]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'edge-panel.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(BlockedError)
  })

  it('is Blocked when a frame with no app’s ids precedes an unreadable Chrome', async function () {
    const error = await awayFromApp(
      device([
        appScreen,
        { children: [{ text: 'Loading' }] },
        chromeTab(undefined)
      ]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'no-ids.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(BlockedError)
  })

  it('fails naming the other browser, not the Edge panel launcher', async function () {
    const error = await awayFromApp(
      device([withEdgePanel(appScreen), withEdgePanel(otherBrowser())]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'firefox-edge-panel.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.include(
      'another app, org.mozilla.firefox'
    )
  })

  it('fails naming the other URL when the last read is unreadable', async function () {
    const error = await awayFromApp(
      device([
        appScreen,
        chromeTab('elsewhere.example.test/a'),
        chromeTab(undefined)
      ]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'other-then-unreadable.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.include(
      'Chrome’s URL bar showing elsewhere.example.test/a'
    )
  })

  it('fails naming the app’s screen when the app never left and the last read is blank', async function () {
    const error = await awayFromApp(
      device([appScreen, appScreen, blank]),
      appId,
      { url, shows: title },
      { evidence: join(dir, 'never-left.json'), timeoutMs: 400 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.include(
      'the app’s own screen (' + appId + ')'
    )
  })

  it('fails naming the bar text when Chrome shows another URL', async function () {
    const evidence = join(dir, 'other.json')
    const tab = chromeTab('elsewhere.example.test/a')
    const error = await awayFromApp(
      device([tab]),
      appId,
      { url, shows: title },
      { evidence, timeoutMs: 250 }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.include(
      'Chrome’s URL bar showing elsewhere.example.test/a'
    )
    expect(JSON.parse(readFileSync(evidence, 'utf8'))).to.deep.equal(tab)
  })
})

describe('oldPageCovered', function () {
  const page = (
    visibility: DocumentVisibilityState,
    focused: boolean
  ): Parameters<typeof oldPageCovered>[0] => ({
    evaluate: (async () => ({ visibility, focused })) as any
  })

  it('resolves when the old page reports hidden', async function () {
    await oldPageCovered(page('hidden', true), 50)
  })

  it('resolves when the old page reports unfocused', async function () {
    await oldPageCovered(page('visible', false), 50)
  })

  it('is Blocked on background-tab when it stays visible and focused', async function () {
    const error = await oldPageCovered(page('visible', true), 150).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.match(/^mason-gap:background-tab: /)
  })
})

describe('openedTab', function () {
  const chat = 'https://app.example.test/chat/1'
  function chatPage(
    opens: 'new-tab' | 'same-tab'
  ): Parameters<typeof openedTab>[0] & { tab: object } {
    const tab = {}
    const own = { url: () => (opens === 'same-tab' ? url : chat) }
    const opened = { url: () => url, page: async () => tab }
    const targets: Array<{ url: () => string }> =
      opens === 'same-tab' ? [own] : [own, opened]
    return {
      tab,
      url: () => own.url(),
      target: (() => own) as any,
      browser: (() => ({
        waitForTarget: async (predicate: (target: any) => boolean) =>
          targets.find(predicate)
      })) as any
    }
  }

  it('returns the new tab that holds the URL', async function () {
    const page = chatPage('new-tab')
    expect(await openedTab(page, url, chat)).to.equal(page.tab)
  })

  it('fails, not Blocked, when the chat tab itself navigated to the URL', async function () {
    const error = await openedTab(chatPage('same-tab'), url, chat).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).to.be.instanceOf(Error)
    expect(error).not.to.be.instanceOf(BlockedError)
    expect((error as Error).message).to.match(/in the chat tab itself/)
  })
})
