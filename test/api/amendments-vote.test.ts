import {
  destroy,
  getNetworks,
  query,
  setupTables,
} from '../../src/shared/database'
import { Network } from '../../src/shared/database/networks'
import { fetchValidatorList } from '../../src/shared/utils'

jest.mock('../../src/shared/utils', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../../src/shared/utils',
  )
  return { ...actual, fetchValidatorList: jest.fn() }
})

const mockFetchValidatorList = fetchValidatorList as jest.MockedFunction<
  typeof fetchValidatorList
>

const AMENDMENT_ID =
  'AAAA000000000000000000000000000000000000000000000000000000000001'

// Keys are unique to this suite so cleanup cannot touch other rows.
const MAIN_UNL_MISLABELED = 'nVOTETEST_main_unl_tagged_test'
const MAIN_UNL = 'nVOTETEST_main_unl'
const MAIN_NON_UNL = 'nVOTETEST_main_non_unl'
const TEST_NON_UNL = 'nVOTETEST_test_non_unl'
const TEST_UNL_MISLABELED = 'nVOTETEST_test_unl_tagged_main'
const ALL_KEYS = [
  MAIN_UNL_MISLABELED,
  MAIN_UNL,
  MAIN_NON_UNL,
  TEST_NON_UNL,
  TEST_UNL_MISLABELED,
]

function blobOfSize(
  size: number,
): Awaited<ReturnType<typeof fetchValidatorList>> {
  return {
    sequence: 1,
    expiration: 0,
    validators: Array.from({ length: size }, (_unused, idx) => ({
      validation_public_key: `nHVALIDATOR${idx}`,
      manifest: '',
    })),
  }
}

type AmendmentsModule = typeof import('../../src/api/routes/v1/amendments')

describe('amendments vote', () => {
  let getVotingAmendments: AmendmentsModule['getVotingAmendments']
  let getUnlSize: AmendmentsModule['getUnlSize']
  let main: Network
  let testnet: Network

  beforeAll(async () => {
    mockFetchValidatorList.mockResolvedValue(blobOfSize(35))
    await setupTables()

    const networks = await getNetworks()
    main = networks.find((network) => network.id === 'main') as Network
    testnet = networks.find((network) => network.id === 'test') as Network

    await query('amendments_info')
      .insert({
        id: AMENDMENT_ID,
        name: 'VoteTestAmendment',
        rippled_version: '99.0.0',
        retired: false,
        obsolete: false,
      })
      .onConflict('id')
      .merge()

    await query('validators')
      .insert([
        {
          signing_key: MAIN_UNL_MISLABELED,
          networks: 'test',
          unl: main.unls[0],
        },
        { signing_key: MAIN_UNL, networks: 'main', unl: main.unls[0] },
        { signing_key: MAIN_NON_UNL, networks: 'main', unl: null },
        { signing_key: TEST_NON_UNL, networks: 'test', unl: null },
        {
          signing_key: TEST_UNL_MISLABELED,
          networks: 'main',
          unl: testnet.unls[0],
        },
      ])
      .onConflict('signing_key')
      .merge()

    await query('ballot')
      .insert(
        ALL_KEYS.map((signing_key) => ({
          signing_key,
          ledger_index: '100',
          amendments: AMENDMENT_ID,
        })),
      )
      .onConflict('signing_key')
      .merge()

    // Imported only now: the module loads amendments_info into its cache on
    // import and keeps it for a minute, so it has to see the seeded amendment.
    // eslint-disable-next-line import/dynamic-import-chunkname -- not bundled
    const amendments = await import('../../src/api/routes/v1/amendments')
    getVotingAmendments = amendments.getVotingAmendments
    getUnlSize = amendments.getUnlSize
  })

  afterAll(async () => {
    await query('ballot').whereIn('signing_key', ALL_KEYS).delete()
    await query('validators').whereIn('signing_key', ALL_KEYS).delete()
    await query('amendments_info').where('id', AMENDMENT_ID).delete()
    await destroy()
  })

  test('counts a UNL validator on its UNL network even if mislabeled', async () => {
    const voting = await getVotingAmendments(main)
    const amendment = voting.find((amend) => amend.id === AMENDMENT_ID)

    const keys = amendment?.voted.validators.map((val) => val.signing_key)
    expect(keys?.sort((left, right) => left.localeCompare(right))).toEqual(
      [MAIN_NON_UNL, MAIN_UNL, MAIN_UNL_MISLABELED].sort((left, right) =>
        left.localeCompare(right),
      ),
    )
    // Denominator comes from the published list, threshold from rippled's rule.
    expect(amendment?.threshold).toBe('29/35')
    expect(amendment?.consensus).toBe(
      (2 / 35).toLocaleString(undefined, {
        style: 'percent',
        minimumFractionDigits: 2,
      }),
    )
  })

  test('keeps another network UNL validator out despite its label', async () => {
    mockFetchValidatorList.mockResolvedValue(blobOfSize(8))
    const voting = await getVotingAmendments(testnet)
    const amendment = voting.find((amend) => amend.id === AMENDMENT_ID)

    const keys = amendment?.voted.validators.map((val) => val.signing_key)
    expect(keys?.sort((left, right) => left.localeCompare(right))).toEqual(
      [TEST_NON_UNL, TEST_UNL_MISLABELED].sort((left, right) =>
        left.localeCompare(right),
      ),
    )
  })

  test('falls back to the database count when the list cannot be fetched', async () => {
    mockFetchValidatorList.mockRejectedValue(undefined)
    const fakeNetwork: Network = {
      id: 'vote-test-unfetched',
      entry: '',
      unls: [main.unls[0]],
    }
    const size = await getUnlSize(fakeNetwork)
    const expected = (await query('validators')
      .countDistinct('signing_key AS count')
      .where('unl', main.unls[0])) as Array<{ count: string }>
    expect(size).toBe(Number(expected[0].count))
  })
})
