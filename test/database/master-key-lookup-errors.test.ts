// signingToMaster used to answer "no master key" when its query failed (for
// example a saturated Knex pool). The caller files a validator's hourly row
// under its master key, or under its signing key when it has none, so a failed
// lookup filed that hour under the signing key, where the master key's 24 hour
// and 30 day sums never find it. A failed lookup must reject instead.

const poolTimeout = async (): Promise<never> =>
  Promise.reject(
    new Error(
      'Knex: Timeout acquiring a connection. The pool is probably full.',
    ),
  )

interface FailingBuilder {
  select: () => FailingBuilder
  where: () => FailingBuilder
  then: Promise<never>['then']
}

const failingBuilder = {} as FailingBuilder
Object.assign(failingBuilder, {
  select: (): FailingBuilder => failingBuilder,
  where: (): FailingBuilder => failingBuilder,
  then: async (...args: Parameters<Promise<never>['then']>) =>
    poolTimeout().then(...args),
})

jest.mock('../../src/shared/database/utils', () => ({
  query: (): FailingBuilder => failingBuilder,
  destroy: async (): Promise<void> => undefined,
  tearDown: async (): Promise<void> => undefined,
}))

// eslint-disable-next-line import/first -- must be imported after the mock above
import { signingToMaster } from '../../src/shared/database/agreement'

describe('signingToMaster error', () => {
  it('rejects when the lookup fails, instead of answering "no master key"', async () => {
    await expect(signingToMaster('n9SaturatedPool')).rejects.toThrow(
      'Timeout acquiring a connection',
    )
  })
})
