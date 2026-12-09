import { Request, Response } from 'express'

import { updateBallotState } from '../../src/api/routes/v1/utils'
import { handleValidator } from '../../src/api/routes/v1/validator'
import { db, destroy, query, setupTables } from '../../src/shared/database'

const SIGNING_KEY = 'n9M2anhK2HzFFiJZRoGKhyLpkh55ZdeWw8YyGgvkzN7rgQEcTLPq'

/**
 * Gets the server version the validator endpoint returns.
 *
 * @returns The server_version field of the response.
 */
async function getServerVersion(): Promise<string | undefined> {
  const send = jest.fn<undefined, [{ server_version?: string }]>()
  const res = {
    send,
    status: jest.fn().mockReturnThis(),
  } as unknown as Response
  await handleValidator(
    { params: { publicKey: SIGNING_KEY } } as unknown as Request,
    res,
  )
  return send.mock.calls[0][0].server_version
}

describe('validator cache refresh on a new ballot', () => {
  beforeAll(async () => {
    if (await db().schema.hasTable('validators')) {
      await query('validators').delete('*')
      await query('ballot').delete('*')
    }
    await setupTables()
    await query('validators').insert({
      signing_key: SIGNING_KEY,
      revoked: false,
      chain: 'main',
      networks: 'main',
      server_version: '2.4.0',
    })
    await query('ballot').insert({
      signing_key: SIGNING_KEY,
      ledger_index: '255',
    })
    await updateBallotState()
  })

  afterAll(async () => {
    await query('validators').delete('*')
    await query('ballot').delete('*')
    await destroy()
  })

  test('keeps the cache while the ballots do not change', async () => {
    expect(await getServerVersion()).toBe('2.4.0')
    await query('validators')
      .where({ signing_key: SIGNING_KEY })
      .update({ server_version: '2.5.0' })
    await updateBallotState()

    expect(await getServerVersion()).toBe('2.4.0')
  })

  test('refreshes the cache after a new flag ledger ballot', async () => {
    await query('ballot')
      .where({ signing_key: SIGNING_KEY })
      .update({ ledger_index: '511' })
    await updateBallotState()

    expect(await getServerVersion()).toBe('2.5.0')
  })
})
