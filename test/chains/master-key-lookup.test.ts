// A validator's hourly row is filed under its master key, or under its
// signing key when it has none. When the lookup of that key fails, the answer
// of its last success stands; with no earlier answer the hour is not filed.

import agreement from '../../src/connection-manager/agreement'
import chains from '../../src/connection-manager/chains'
import { saveHourlyAgreement, signingToMaster } from '../../src/shared/database'
import { Chain } from '../../src/shared/types'

const score = { validated: 0, missed: 0, incomplete: false }

jest.mock('../../src/shared/database', () => {
  const actual: typeof import('../../src/shared/database') = jest.requireActual(
    '../../src/shared/database',
  )
  return {
    __esModule: true,
    ...actual,
    signingToMaster: jest.fn(),
    saveHourlyAgreement: jest.fn(async () => undefined),
    saveDailyAgreement: jest.fn(async () => undefined),
    getAgreementScores: jest.fn(async () => score),
    update1HourValidatorAgreement: jest.fn(async () => undefined),
    update24HourValidatorAgreement: jest.fn(async () => undefined),
    update30DayValidatorAgreement: jest.fn(async () => undefined),
    purgeHourlyAgreementScores: jest.fn(async () => undefined),
  }
})

jest.mock('../../src/shared/utils', () => {
  const actual: typeof import('../../src/shared/utils') = jest.requireActual(
    '../../src/shared/utils',
  )
  return {
    __esModule: true,
    ...actual,
    getLists: jest.fn(async () => ({})),
  }
})

const MASTER = 'nHMasterKey'

const lookup = signingToMaster as unknown as jest.Mock<
  Promise<string | undefined>,
  [string]
>
const saved = saveHourlyAgreement as unknown as jest.Mock<
  Promise<void>,
  [{ main_key: string }]
>

/**
 * Runs one hourly agreement batch for one validator.
 *
 * @param signing_key - The validator's signing key.
 * @returns Void.
 */
async function runHour(signing_key: string): Promise<void> {
  const chain: Chain = {
    id: 'chain.0',
    current: 100,
    first: 100,
    validators: new Set([signing_key]),
    updated: 0,
    ledgers: new Set(['HASH100']),
    incomplete: false,
  }
  jest.spyOn(chains, 'calculateChainsFromLedgers').mockReturnValue([chain])
  jest.spyOn(chains, 'purgeChains').mockResolvedValue(undefined)
  saved.mockClear()
  await agreement.calculateAgreement()
}

const failure = new Error('simulated pool timeout')

// Each test uses its own signing key: the last answers are kept per key.
describe('master key lookup in the hourly agreement run', () => {
  beforeEach(() => {
    lookup.mockReset()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('a failed lookup after a success files the hour under the last known master key', async () => {
    lookup.mockResolvedValueOnce(MASTER).mockRejectedValueOnce(failure)

    await runHour('n9HasMasterKey')
    expect(saved.mock.calls[0][0].main_key).toBe(MASTER)

    await runHour('n9HasMasterKey')
    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved.mock.calls[0][0].main_key).toBe(MASTER)
  })

  test('a failed lookup after "no master key" files the hour under the signing key', async () => {
    lookup.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure)

    await runHour('n9NoMasterKey')
    expect(saved.mock.calls[0][0].main_key).toBe('n9NoMasterKey')

    await runHour('n9NoMasterKey')
    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved.mock.calls[0][0].main_key).toBe('n9NoMasterKey')
  })

  test('a failed lookup with no earlier answer files nothing', async () => {
    lookup.mockRejectedValue(failure)

    await expect(runHour('n9NeverLookedUp')).resolves.toBeUndefined()

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(saved).not.toHaveBeenCalled()
  })
})
