import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { copyOf } from '../../test/fadingCopy'
import {
  find,
  layOutAll,
  mount,
  press,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { getTheme } from '../theme/ThemeContext'
import { PagedListEmpty, PagedListEnd, PagedListStart } from './PagedListEnd'

describe('PagedListEnd', function () {
  afterEach(unmount)

  it('shows nothing with nothing on its way', async function () {
    await mount(
      <PagedListEnd
        list={{
          loadingMore: false,
          failed: false,
          failedWay: undefined,
          retry: async () => undefined
        }}
      />
    )
    expect(document.body.textContent).equals('')
  })

  it('shows a spinner while the next page is on its way', async function () {
    await mount(
      <PagedListEnd
        list={{
          loadingMore: true,
          failed: false,
          failedWay: undefined,
          retry: async () => undefined
        }}
      />
    )
    expect(document.querySelector('[aria-label="Loading"]')).not.equals(null)
  })

  it('offers Retry for a page it could not read', async function () {
    let retried = 0
    await mount(
      <PagedListEnd
        list={{
          loadingMore: false,
          failed: true,
          failedWay: 'next',
          retry: async () => {
            retried++
          }
        }}
      />
    )
    expect(document.body.textContent).includes('Could not load more')
    const [note] = document.querySelectorAll(
      '[data-testid="paged-list-end-failed"] [dir="auto"]'
    )
    expect(getComputedStyle(note).fontFamily).includes(
      getTheme().regularTextFont.split(',')[0].replace(/["']/g, '')
    )
    expect(find('Retry')).not.equals(undefined)
    await press('Retry')
    expect(retried).equals(1)
  })

  it('fades the spinner and Retry into each other, the spinner Retry brings back as tall as Retry', async function () {
    const show = async (
      state: 'loading' | 'failed' | 'none'
    ): Promise<void> => {
      await redraw(
        <PagedListEnd
          list={{
            loadingMore: state === 'loading',
            failed: state === 'failed',
            failedWay: state === 'failed' ? 'next' : undefined,
            retry: async () => undefined
          }}
        />
      )
    }
    const spinner = (): Element =>
      document.querySelector('[aria-label="Loading"]')!
    const failure = (): Element =>
      document.querySelector('[data-testid="paged-list-end-failed"]')!
    /** The height the end's box is held to, if any. */
    const room = (node: Element): string =>
      copyOf(node).view.parentElement!.style.minHeight
    await show('loading')
    expect(room(spinner())).equals('')
    await show('failed')
    expect(copyOf(spinner()).leaving).equals(true)
    expect(copyOf(failure()).leaving).equals(false)
    await settle(300)
    await layOutAll(100)
    await show('loading')
    expect(copyOf(failure()).leaving).equals(true)
    expect(room(spinner())).equals('100px')
    // The page came: its place stands until the rows are drawn, then goes.
    await settle(300)
    await show('none')
    expect(copyOf(spinner()).leaving).equals(true)
    expect(room(spinner())).equals('100px')
    await settle(300)
    await settle(300)
    expect(document.querySelector('[aria-label="Loading"]')).equals(null)
    // The next one's spinner is its own height again.
    await show('loading')
    expect(room(spinner())).equals('')
  })

  it('offers Retry for an older page at the start, not the end', async function () {
    let retried = 0
    const list = {
      loadingMore: false,
      failed: true,
      failedWay: 'previous' as const,
      retry: async () => {
        retried++
      }
    }
    await mount(
      <>
        <PagedListStart list={list} />
        <PagedListEnd list={list} />
      </>
    )
    const start = document.querySelector(
      '[data-testid="paged-list-start-failed"]'
    )
    expect(start?.textContent).includes('Could not load more')
    expect(
      document.querySelector('[data-testid="paged-list-end-failed"]')
    ).equals(null)
    expect(document.body.textContent?.split('Could not load more')).has.length(
      2
    )
    await press('Retry')
    expect(retried).equals(1)
  })

  it('offers Retry for a later page at the end, not the start', async function () {
    const list = {
      loadingMore: false,
      failed: true,
      failedWay: 'next' as const,
      retry: async () => undefined
    }
    await mount(
      <>
        <PagedListStart list={list} />
        <PagedListEnd list={list} />
      </>
    )
    expect(
      document.querySelector('[data-testid="paged-list-start-failed"]')
    ).equals(null)
    expect(
      document.querySelector('[data-testid="paged-list-end-failed"]')
        ?.textContent
    ).includes('Could not load more')
  })
})

describe('PagedListEmpty', function () {
  afterEach(unmount)

  const none = <span>Nothing here yet.</span>
  const list = (
    state: Partial<{ loading: boolean; empty: boolean; error: unknown }>,
    refresh: () => Promise<void> = async () => undefined
  ): {
    loading: boolean
    empty: boolean
    error: unknown
    refresh: () => Promise<void>
  } => ({ loading: false, empty: false, error: undefined, refresh, ...state })

  it('shows the spinner while the first page is on its way', async function () {
    await mount(
      <PagedListEmpty
        list={list({ loading: true })}
        loadingLabel="Loading games"
        none={none}
      />
    )
    expect(document.querySelector('[aria-label="Loading games"]')).not.equals(
      null
    )
    expect(document.body.textContent).not.includes('Nothing here yet.')
  })

  it('says the screen’s own words in place of the spinner while it loads, and only then', async function () {
    const words = <span>Loading players…</span>
    await mount(
      <PagedListEmpty
        list={list({ loading: true })}
        loadingWords={words}
        none={none}
      />
    )
    expect(document.body.textContent).equals('Loading players…')
    expect(document.querySelector('[aria-label="Loading"]')).equals(null)
    await unmount()
    await mount(
      <PagedListEmpty
        list={list({ empty: true })}
        loadingWords={words}
        none={none}
      />
    )
    expect(document.body.textContent).equals('Nothing here yet.')
  })

  it('says what an empty list says, and nothing while rows may still come', async function () {
    await mount(<PagedListEmpty list={list({ empty: true })} none={none} />)
    expect(document.body.textContent).equals('Nothing here yet.')
    await unmount()
    await mount(<PagedListEmpty list={list({})} none={none} />)
    expect(document.body.textContent).equals('')
  })

  it('offers Retry for a first page it could not read, which reads it again', async function () {
    let refreshed = 0
    await mount(
      <PagedListEmpty
        list={list({ error: new Error('Server error') }, async () => {
          refreshed++
        })}
        none={none}
      />
    )
    expect(document.body.textContent).includes('Server error')
    expect(document.body.textContent).not.includes('Nothing here yet.')
    await press('Retry')
    expect(refreshed).equals(1)
  })

  it('leaves the failure to a screen that says it, and retries as it asks', async function () {
    let retried = 0
    await mount(
      <PagedListEmpty
        list={list({ error: 'down' })}
        none={none}
        saysFailure={false}
        onRetry={() => {
          retried++
        }}
      />
    )
    expect(document.querySelector('[role="alert"]')).equals(null)
    await press('Retry')
    expect(retried).equals(1)
    await unmount()
    await mount(
      <PagedListEmpty
        list={list({ error: 'down' })}
        none={none}
        failure="Cannot load games"
      />
    )
    expect(document.body.textContent).includes('Cannot load games')
  })
})
