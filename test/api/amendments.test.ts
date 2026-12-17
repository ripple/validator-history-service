import { Request, Response } from 'express'

import { handleAmendmentsVote } from '../../src/api/routes/v1/amendments'
import { CACHE_INTERVAL_MILLIS } from '../../src/api/routes/v1/utils'
import { destroy, query, setupTables } from '../../src/shared/database'

// Enabled on the network, but VHS never witnessed the EnableAmendment ledger,
// so there is no enable record to go with it (DGE-9689).
const ENABLED_WITHOUT_TX =
  'DAF3A6EB04FA5DC51E8E4F23E9B7022B693EFA636F23F22664746C77B5786B23'
// Supported on the network and genuinely still in voting.
const IN_VOTING =
  '89B634EF58F194A5BFE76F2E4CD82089C98DBA5C49BEAB44CEFB0460C2F52F9E'

interface VoteResponse {
  result: string
  count: number
  amendments: Array<{
    id: string
    name: string
    tx_hash?: string
    date?: Date
    voted?: { count: number }
  }>
}

const flushPromises = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 100)
  })

/**
 * Call the vote endpoint with the response caches forced stale, so it reads
 * the rows this test just wrote.
 *
 * @param network - The network to request.
 * @returns The response body.
 */
async function requestVotes(network: string): Promise<VoteResponse> {
  const req = { params: { network } } as unknown as Request
  const sent: VoteResponse[] = []
  const send = (body: VoteResponse): void => {
    sent.push(body)
  }
  const res = {
    send,
    status(): { send: (body: VoteResponse) => void } {
      return { send }
    },
  } as unknown as Response

  const realNow = Date.now()
  const nowSpy = jest
    .spyOn(Date, 'now')
    .mockReturnValue(realNow + 10 * CACHE_INTERVAL_MILLIS)
  try {
    // The cache refresh fans out over the networks without awaiting them, so
    // the first call primes it and the second one reads it.
    await handleAmendmentsVote(req, res)
    await flushPromises()
    await handleAmendmentsVote(req, res)
    await flushPromises()
  } finally {
    nowSpy.mockRestore()
  }

  return sent[sent.length - 1]
}

describe('amendments vote endpoint', () => {
  beforeAll(async () => {
    await setupTables()
    await query('amendments_status').delete('*')
    await query('amendments_info').delete('*')
    await query('amendments_info').insert([
      {
        id: ENABLED_WITHOUT_TX,
        name: 'DeepFreeze',
        rippled_version: '2.4.0',
        retired: false,
        obsolete: false,
      },
      {
        id: IN_VOTING,
        name: 'SomeVotingAmendment',
        rippled_version: '2.5.0',
        retired: false,
        obsolete: false,
      },
    ])
    await query('amendments_status').insert([
      {
        amendment_id: ENABLED_WITHOUT_TX,
        networks: 'dev',
        ledger_index: null,
        tx_hash: null,
        date: null,
        eta: null,
        enabled: true,
      },
      {
        amendment_id: IN_VOTING,
        networks: 'dev',
        ledger_index: null,
        tx_hash: null,
        date: null,
        eta: null,
        enabled: false,
      },
    ])
  })

  afterAll(async () => {
    await query('amendments_status').delete('*')
    await query('amendments_info').delete('*')
    await destroy()
  })

  test('reports an amendment enabled without an enable record as enabled, not in voting', async () => {
    const body = await requestVotes('dev')

    const amendment = body.amendments.find(
      (amend) => amend.id === ENABLED_WITHOUT_TX,
    )

    expect(body.result).toBe('success')
    expect(amendment).toBeDefined()
    // No `voted` key is what marks an amendment as enabled to its consumers.
    expect(amendment?.voted).toBeUndefined()
    expect(amendment?.tx_hash ?? null).toBe(null)
    expect(amendment?.date ?? null).toBe(null)
  })

  test('still reports an amendment that is not enabled as in voting', async () => {
    const body = await requestVotes('dev')

    const amendment = body.amendments.find((amend) => amend.id === IN_VOTING)

    expect(amendment).toBeDefined()
    expect(amendment?.voted).toBeDefined()
    expect(amendment?.voted?.count).toBe(0)
  })
})
