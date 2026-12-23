import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { Locality } from '../../common/locality'
import { propsAround } from '../../test/drawnProps'
import {
  fill,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { byId, onPlatform, shrinksAway, tap } from '../../test/motionDom'
import { TimezonePicker } from './EventScheduleFields'

const city = {
  id: 'city-1',
  primary: 'Springfield',
  secondary: 'Illinois, United States'
}
const location: Locality = {
  city: city.primary,
  region: 'Illinois',
  country: 'US',
  placeId: city.id,
  timezone: 'America/Chicago'
}
type Client = Pick<TeamStationClient, 'citySuggestions' | 'location'>
const result = {
  suggestions: [city],
  provider: 'google' as const,
  attribution: 'Powered by Google'
}

describe('timezone city selection', () => {
  afterEach(unmount)
  async function open(client: Client, chosen: string[]): Promise<void> {
    await mount(
      <TimezonePicker
        client={client}
        value="UTC"
        onChoose={zone => {
          chosen.push(zone)
        }}
        onCancel={() => {
          chosen.push('cancel')
        }}
      />
    )
    await fill('Find time zone', 'Springfield')
    await settle(550)
  }
  it('disambiguates cities and resolves their IANA zone', async () => {
    const chosen: string[] = []
    await open(
      { citySuggestions: async () => result, location: async () => location },
      chosen
    )
    expect(text()).includes(city.secondary)
    expect(text()).includes('Powered by Google')
    await press(`Use city ${city.primary}, ${city.secondary}`)
    expect(chosen).deep.equals(['America/Chicago'])
  })
  it('takes no tap on a city that arrives or a zone it pushes until they stand', async () => {
    const still = preferMotion(false)
    try {
      const chosen: string[] = []
      await mount(
        <TimezonePicker
          client={{
            citySuggestions: async () => result,
            location: async () => location
          }}
          value="UTC"
          onChoose={zone => {
            chosen.push(zone)
          }}
          onCancel={() => undefined}
        />
      )
      const zone = 'Use time zone America/Chicago'
      expect(await tap(find(zone))).equals(true)
      await fill('Find time zone', 'Chicago')
      await settle(530)
      const found = `Use city ${city.primary}, ${city.secondary}`
      expect(await tap(find(found))).equals(false)
      expect(await tap(find(zone))).equals(false)
      expect(chosen).length(1)
      await settle(300)
      expect(await tap(find(found))).equals(true)
      expect(chosen).length(2)
    } finally {
      still()
    }
  })
  it('draws no time zone again as a search’s spinner, cities and settling come and go', async () => {
    const still = preferMotion(false)
    try {
      let answer!: (found: typeof result) => void
      await mount(
        <TimezonePicker
          client={{
            citySuggestions: async () =>
              await new Promise(resolve => {
                answer = resolve
              }),
            location: async () => location
          }}
          value="UTC"
          onChoose={() => undefined}
          onCancel={() => undefined}
        />
      )
      await fill('Find time zone', 'Chicago')
      const props = (): unknown =>
        propsAround(
          find('Use time zone America/Chicago')!,
          'accessibilityLabel'
        )
      const drawn = props()
      await settle(550)
      await act(async () => {
        answer(result)
      })
      expect(text()).includes(city.secondary)
      await settle(350)
      expect(props()).equals(drawn)
    } finally {
      still()
    }
  })
  it('has its search under the title in a browser and docked on a phone', async () => {
    const place = async (): Promise<void> => {
      await mount(
        <TimezonePicker
          value="UTC"
          onChoose={() => undefined}
          onCancel={() => undefined}
        />
      )
    }
    const field = (): Element =>
      document.querySelector('[aria-label="Find time zone"]')!
    const before = (): boolean =>
      (field().compareDocumentPosition(find('Use time zone UTC')!) &
        window.Node.DOCUMENT_POSITION_FOLLOWING) !==
      0
    await place()
    expect(byId('search-dock')).equals(null)
    expect(before()).equals(true)
    await unmount()
    const web = onPlatform('ios')
    try {
      await place()
      expect(byId('search-dock')!.contains(field())).equals(true)
      expect(before()).equals(false)
      expect(byId('search-field-clearance')).not.equals(null)
    } finally {
      await unmount()
      web()
    }
  })
  it('looks cities up once typing has paused for half a second', async () => {
    const asked: string[] = []
    await mount(
      <TimezonePicker
        client={{
          citySuggestions: async query => {
            asked.push(query)
            return result
          },
          location: async () => location
        }}
        value="UTC"
        onChoose={() => undefined}
        onCancel={() => undefined}
      />
    )
    await fill('Find time zone', 'Spring')
    await settle(300)
    await fill('Find time zone', 'Springfield')
    await settle(300)
    expect(asked).deep.equals([])
    await settle(300)
    expect(asked).deep.equals(['Springfield'])
  })
  it('asks at once on a retry, and waits again for the next key', async () => {
    const asked: string[] = []
    await open(
      {
        citySuggestions: async query => {
          asked.push(query)
          throw Error('offline')
        },
        location: async () => location
      },
      []
    )
    expect(asked).deep.equals(['Springfield'])
    await press('Retry city search')
    expect(asked).deep.equals(['Springfield', 'Springfield'])
    await fill('Find time zone', 'Shelbyville')
    await settle(300)
    expect(asked).length(2)
    await settle(300)
    expect(asked).deep.equals(['Springfield', 'Springfield', 'Shelbyville'])
  })
  it('retries failed searches and failed city resolution', async () => {
    const chosen: string[] = []
    let searches = 0
    let resolutions = 0
    await open(
      {
        citySuggestions: async () => {
          if (++searches === 1) throw Error('offline')
          return result
        },
        location: async () => {
          if (++resolutions === 1) throw Error('offline')
          return location
        }
      },
      chosen
    )
    expect(text()).includes('City lookup is unavailable')
    await press('Retry city search')
    await press(`Use city ${city.primary}, ${city.secondary}`)
    expect(text()).includes('time zone could not load')
    expect(chosen).deep.equals([])
    await press(`Use city ${city.primary}, ${city.secondary}`)
    expect(chosen).deep.equals(['America/Chicago'])
  })
  it('ignores late search responses and resolves only the latest query', async () => {
    let complete!: (value: typeof result) => void
    const chosen: string[] = []
    await open(
      {
        citySuggestions: async query =>
          query === 'Springfield'
            ? await new Promise(resolve => {
                complete = resolve
              })
            : { ...result, suggestions: [] },
        location: async () => location
      },
      chosen
    )
    await fill('Find time zone', 'No such city')
    await settle(550)
    await act(async () => {
      complete(result)
    })
    expect(text()).not.includes(city.secondary)
    expect(text()).includes('No matching cities or time zones')
  })
  for (const exit of ['query', 'cancel', 'zone', 'unmount'])
    it(`ignores an in-flight city selection after ${exit}`, async () => {
      let complete!: (value: Locality) => void
      const chosen: string[] = []
      await open(
        {
          citySuggestions: async () => result,
          location: async () =>
            await new Promise(resolve => {
              complete = resolve
            })
        },
        chosen
      )
      await press(`Use city ${city.primary}, ${city.secondary}`)
      if (exit === 'query' || exit === 'zone')
        await fill('Find time zone', 'UTC')
      if (exit === 'cancel') await press('Cancel time zone picker')
      if (exit === 'zone') await press('Use time zone UTC')
      if (exit === 'unmount') await unmount()
      await act(async () => {
        complete(location)
      })
      expect(chosen).deep.equals(
        exit === 'cancel' ? ['cancel'] : exit === 'zone' ? ['UTC'] : []
      )
    })
  it('shrinks its lines and its cities away as the search changes', async () => {
    const still = preferMotion(false)
    try {
      let answer!: (value: typeof result) => void
      let fail!: (error: Error) => void
      await open(
        {
          citySuggestions: async () =>
            await new Promise((resolve, reject) => {
              answer = resolve
              fail = reject
            }),
          location: async () => location
        },
        []
      )
      await settle(300)
      await shrinksAway('zone-loading', async () => {
        await act(async () => {
          answer(result)
        })
      })
      expect(byId(`zone-city-${city.id}`)).not.equals(null)
      expect(byId('zone-attribution')).not.equals(null)
      await shrinksAway(`zone-city-${city.id}`, async () => {
        await fill('Find time zone', 'Nowhere')
      })
      await settle(550)
      await act(async () => {
        answer({ ...result, suggestions: [], attribution: '' })
      })
      await settle(300)
      await shrinksAway('zone-none', async () => {
        await fill('Find time zone', 'Elsewhere')
      })
      await settle(550)
      await act(async () => {
        fail(Error('offline'))
      })
      await settle(300)
      expect(byId('zone-error')).not.equals(null)
      await shrinksAway('zone-retry', async () => {
        await press('Retry city search')
      })
    } finally {
      still()
    }
  })
})
