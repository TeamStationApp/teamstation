import { expect } from 'chai'
import { describe, it } from 'mocha'

import { quiet, testPrefix, testRedisUrl } from '../../test/scoreboardKit'
import type { Bucket } from '../middleware/apiRateLimits'
import { makeScoreboardClient, quit } from '../scoreboard/scoreboardStore'
import { sharedBudgets } from './apiBudgets'

describe('API budgets in Valkey', function () {
  this.timeout(15000)

  it('gives back what a caller returns, for every worker, and keeps no key once nothing is owed', async function () {
    const prefix = testPrefix()
    const clients = [1, 2].map(() => makeScoreboardClient(testRedisUrl, quiet))
    for (const client of clients) await client.connect()
    const [one, two] = clients.map(client =>
      sharedBudgets(client, prefix, 'enforce', quiet)
    )
    try {
      const place = (units = 1): Bucket[] => [
        {
          key: 'account:one:import-running',
          budget: [60_000, 1],
          scope: 'account',
          tier: 'import',
          units
        }
      ]
      const taken = await one.spend(place())
      expect(taken).deep.equals({
        backend: 'shared',
        retryAfterSec: 0,
        limiting: -1
      })
      expect((await two.spend(place())).retryAfterSec).within(59, 60)
      expect((await one.spend(place(-1))).retryAfterSec).equals(0)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await clients[0].keys(`${prefix}:*import-running`)).deep.equals([])
      // Returned twice, it is still one place.
      expect((await one.spend(place(-1))).retryAfterSec).equals(0)
      expect((await two.spend(place())).retryAfterSec).equals(0)
      expect((await one.spend(place())).retryAfterSec).within(59, 60)
      await two.spend(place(-1))
    } finally {
      for (const store of [one, two]) store.close()
      await Promise.all(clients.map(quit))
    }
  })
})
