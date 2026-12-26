import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { storedPictures } from '../../test/storedPictures'
import { ThemeProvider } from '../theme/ThemeContext'
import { CachedPicture, PictureDirectoriesContext } from './CachedPicture'
import { PlacePhoto } from './PlacePhoto'

let root: Root | undefined
let host: HTMLElement | undefined
/** Every picture react-native-web asked the browser for. */
let requested: string[] = []
/** The browser's answer to each of those. */
let pictures: Array<{ src: string; onload: unknown; onerror: unknown }> = []
const originalImage = window.Image

async function render(element: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  return host
}

const tagged = (id: string): HTMLElement | null =>
  host!.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const button = (label: string): HTMLElement =>
  host!.querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`)!
async function tap(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
  })
}

const VENUE = 'https://cdn.example.test/images/venue/cc-640.png'
const FIELD = 'https://cdn.example.test/images/field/dd-640.png'

describe('PlacePhoto', function () {
  before(function () {
    window.Image = class {
      onerror: unknown
      onload: unknown
      private source = ''
      get src(): string {
        return this.source
      }

      set src(value: string) {
        this.source = value
        requested.push(value)
        pictures.push(this)
      }
    } as unknown as typeof Image
  })
  after(function () {
    window.Image = originalImage
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    host = undefined
    requested = []
    pictures = []
  })

  it('draws a stored venue or field photo offline', async function () {
    const { directories, fileOf } = await storedPictures([VENUE, FIELD])
    const container = await render(
      <PictureDirectoriesContext.Provider value={directories}>
        <PlacePhoto uri={VENUE} name="Example Park" />
        <PlacePhoto uri={FIELD} name="Field 1" />
      </PictureDirectoriesContext.Provider>
    )
    expect(requested).deep.equals([fileOf(VENUE), fileOf(FIELD)])
    expect(container.querySelectorAll('[data-testid="place-photo"]')).length(2)
    expect(container.querySelector('[data-testid="place-photo-empty"]')).equals(
      null
    )
  })

  it('draws the empty frame offline with none stored, and with no photo', async function () {
    const { directories } = await storedPictures([])
    const container = await render(
      <PictureDirectoriesContext.Provider value={directories}>
        <PlacePhoto uri={VENUE} name="Example Park" />
        <PlacePhoto uri={null} name="Field 1" />
      </PictureDirectoriesContext.Provider>
    )
    expect(requested).deep.equals([])
    expect(
      container.querySelectorAll('[data-testid="place-photo-empty"]')
    ).length(2)
    expect(
      container
        .querySelector('[data-testid="place-photo-empty"]')
        ?.getAttribute('aria-label')
    ).equals('Example Park: no photo yet')
  })

  it('draws the photo from its URL where no directory is open', async function () {
    await render(<PlacePhoto uri={VENUE} name="Example Park" />)
    expect(requested).deep.equals([VENUE])
    expect(tagged('place-photo')?.getAttribute('aria-label')).equals(
      'Example Park photo'
    )
  })

  it('tells a picture’s host once it can be drawn, or its fallback is', async function () {
    const told: Array<[string, boolean]> = []
    const { directories } = await storedPictures([])
    const picture = (uri: string | null, name: string): React.ReactElement => (
      <CachedPicture
        uri={uri}
        onSettled={drawn => {
          told.push([name, drawn])
        }}
      />
    )
    await render(
      <>
        {picture(VENUE, 'loads')}
        {picture(FIELD, 'fails')}
        {picture(null, 'none')}
        <PictureDirectoriesContext.Provider value={directories}>
          {picture(VENUE, 'offline')}
        </PictureDirectoriesContext.Provider>
      </>
    )
    // Offline with no file, or with no photo, its fallback stands at once.
    expect(told).deep.equals([
      ['none', false],
      ['offline', false]
    ])
    await act(async () => {
      const [loads, fails] = pictures
      ;(loads.onload as (event: unknown) => void)({})
      ;(fails.onerror as () => void)()
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(Object.fromEntries(told)).deep.equals({
      none: false,
      offline: false,
      loads: true,
      fails: false
    })
  })

  it('tells a picture’s host again once the phone has the file of one that would not load, asking for its address no more', async function () {
    let reachable = false
    const downloads: string[] = []
    const { directories, fileOf } = await storedPictures(
      [],
      false,
      async url => {
        downloads.push(url)
        if (!reachable) throw new Error('offline')
      }
    )
    const told: boolean[] = []
    await render(
      <PictureDirectoriesContext.Provider value={directories}>
        <CachedPicture
          uri={VENUE}
          onSettled={drawn => {
            told.push(drawn)
          }}
        />
      </PictureDirectoriesContext.Provider>
    )
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    await act(async () => {
      // The browser's picture asks again as the download's end draws it.
      ;(pictures.at(-1)!.onerror as () => void)()
      await settle()
    })
    expect(told).deep.equals([false])
    requested = []
    await act(async () => {
      directories.offline = true
      await settle()
    })
    reachable = true
    await act(async () => {
      directories.offline = false
      await settle()
    })
    expect(downloads).deep.equals([VENUE, VENUE])
    expect([...new Set(requested)]).deep.equals([fileOf(VENUE)])
    await act(async () => {
      ;(pictures.at(-1)!.onload as (event: unknown) => void)({})
      await settle()
    })
    expect(told).deep.equals([false, true])
  })

  it('draws the mark at once for a photo known not to load, asking for nothing', async function () {
    await render(
      <>
        <PlacePhoto uri={VENUE} name="Example Park" broken />
        <PlacePhoto
          uri={FIELD}
          name="Field 1"
          broken
          onChangePhoto={() => undefined}
        />
      </>
    )
    expect(requested).deep.equals([])
    expect(tagged('place-photo')).equals(null)
    expect(host!.querySelectorAll('[data-testid="place-photo-empty"]')).length(
      2
    )
    // Still one to change, never one to add.
    expect(
      button('Change Field 1 photo').querySelector(
        '[data-testid="place-photo-empty"]'
      )
    ).not.equals(null)
    expect(host!.textContent).not.includes('Add Photo')
  })

  it('is only drawn, with no way to change it, for everyone else', async function () {
    const container = await render(
      <>
        <PlacePhoto uri={VENUE} name="Example Park" />
        <PlacePhoto uri={null} name="Field 1" />
      </>
    )
    expect(container.querySelectorAll('[role="button"]')).length(0)
    expect(tagged('edit-badge')).equals(null)
    expect(tagged('place-photo-empty')?.textContent).not.equals('')
  })

  it('adds a photo from a pill centred in the empty tile', async function () {
    let changes = 0
    await render(
      <PlacePhoto
        uri={null}
        name="Field 1"
        onChangePhoto={() => {
          changes++
        }}
      />
    )
    const tile = tagged('place-photo-empty')!
    // The pill and nothing else: no field mark, no pencil.
    expect(tile.textContent).equals('Add Photo')
    expect(tagged('edit-badge')).equals(null)
    const style = getComputedStyle(tile)
    expect([style.alignItems, style.justifyContent]).deep.equals([
      'center',
      'center'
    ])
    expect(tile.contains(button('Add Field 1 photo'))).equals(true)
    await tap(tile)
    expect(changes).equals(0)
    await tap(button('Add Field 1 photo'))
    expect(changes).equals(1)
  })

  it('changes a photo from anywhere on it, its pencil at the top right', async function () {
    let changes = 0
    await render(
      <PlacePhoto
        uri={VENUE}
        name="Example Park"
        onChangePhoto={() => {
          changes++
        }}
      />
    )
    const frame = button('Change Example Park photo')
    expect(frame.contains(tagged('place-photo'))).equals(true)
    const pencil = tagged('edit-badge')!
    expect(pencil.parentElement).equals(frame)
    const style = getComputedStyle(pencil)
    expect([style.top, style.right]).deep.equals(['8px', '8px'])
    await tap(tagged('place-photo')!)
    expect(changes).equals(1)
  })

  it('still changes a photo it cannot draw, and never offers to add one', async function () {
    const { directories } = await storedPictures([])
    let changes = 0
    await render(
      <PictureDirectoriesContext.Provider value={directories}>
        <PlacePhoto
          uri={VENUE}
          name="Example Park"
          onChangePhoto={() => {
            changes++
          }}
        />
      </PictureDirectoriesContext.Provider>
    )
    const frame = button('Change Example Park photo')
    const tile = tagged('place-photo-empty')!
    expect(frame.contains(tile)).equals(true)
    // The field mark, as on the tile nobody may change.
    expect(tile.textContent).not.equals('')
    expect(tile.textContent).not.includes('Add Photo')
    expect(tagged('edit-badge')?.parentElement).equals(frame)
    await tap(tile)
    expect(changes).equals(1)
  })

  it('does not press while it is disabled', async function () {
    let changes = 0
    const change = (): void => {
      changes++
    }
    await render(
      <>
        <PlacePhoto
          uri={VENUE}
          name="Example Park"
          disabled
          onChangePhoto={change}
        />
        <PlacePhoto uri={null} name="Field 1" disabled onChangePhoto={change} />
      </>
    )
    for (const label of ['Change Example Park photo', 'Add Field 1 photo']) {
      expect(button(label).getAttribute('aria-disabled'), label).equals('true')
      await tap(button(label))
    }
    expect(changes).equals(0)
  })
})
