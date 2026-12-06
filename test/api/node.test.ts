import { Request, Response } from 'express'

import { handleNode } from '../../src/api/routes/v1/nodes'
import { destroy, query, setupTables } from '../../src/shared/database'

// Crawled two hours ago, so it is outside the one-hour node cache and has to
// be read from the database.
const KNOWN_NODE_KEY = 'n9KnownNodeCrawledTwoHoursAgo'
const UNKNOWN_NODE_KEY = 'n9UnknownNodeNotInDatabase'

/**
 * Invokes the node handler with a mocked response.
 *
 * @param publicKey - Key to look up.
 * @returns The mocked status and send functions.
 */
async function getNode(publicKey: string): Promise<{
  status: jest.Mock<Response, [number]>
  send: jest.Mock<undefined, [unknown]>
}> {
  const send = jest.fn<undefined, [unknown]>()
  const status = jest.fn<Response, [number]>().mockReturnThis()
  const res = { send, status } as unknown as Response
  const req = { params: { publicKey } } as unknown as Request

  await handleNode(req, res)

  return { status, send }
}

describe('tests for node endpoint', () => {
  beforeAll(async () => {
    await setupTables()
    await query('crawls')
      .insert({
        public_key: KNOWN_NODE_KEY,
        start: new Date(Date.now() - 2 * 60 * 60 * 1000),
        networks: 'main',
        version: 'rippled-2.4.0',
      })
      .onConflict('public_key')
      .merge()
  })

  afterAll(async () => {
    await destroy()
  })

  it('returns an uncached node from the database', async () => {
    const { status, send } = await getNode(KNOWN_NODE_KEY)

    expect(status).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledWith(200)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      node_public_key: KNOWN_NODE_KEY,
      networks: 'main',
      version: 'rippled-2.4.0',
      result: 'success',
    })
  })

  it('returns a single 404 for an unknown node', async () => {
    const { status, send } = await getNode(UNKNOWN_NODE_KEY)

    expect(status).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledWith(404)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      result: 'error',
      message: 'node not found',
    })
  })

  // Runs last: it closes the connection pool to make the lookup fail.
  it('returns a single generic 500 when the database fails', async () => {
    await query('crawls').where({ public_key: KNOWN_NODE_KEY }).delete()
    await destroy()

    const { status, send } = await getNode(KNOWN_NODE_KEY)

    expect(status).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledWith(500)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      result: 'error',
      message: 'internal error',
    })
  })
})
