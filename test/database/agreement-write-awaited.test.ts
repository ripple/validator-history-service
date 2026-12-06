// saveHourlyAgreement and saveDailyAgreement are awaited by their callers,
// which read the 24 hour and 30 day sums from hourly_agreement straight
// afterwards. The save must not resolve before its insert has landed: a
// floating insert lets that read run first, so the sum lacks the newest hour.

let landed = false

const slowInsert = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(() => {
      landed = true
      resolve()
    }, 50)
  })

interface SlowBuilder {
  insert: () => SlowBuilder
  onConflict: () => SlowBuilder
  merge: () => SlowBuilder
  catch: Promise<void>['catch']
}

const slowBuilder = {} as SlowBuilder
Object.assign(slowBuilder, {
  insert: (): SlowBuilder => slowBuilder,
  onConflict: (): SlowBuilder => slowBuilder,
  merge: (): SlowBuilder => slowBuilder,
  catch: async (...args: Parameters<Promise<void>['catch']>) =>
    slowInsert().catch(...args),
})

jest.mock('../../src/shared/database/utils', () => ({
  query: (): SlowBuilder => slowBuilder,
  destroy: async (): Promise<void> => undefined,
  tearDown: async (): Promise<void> => undefined,
}))

// eslint-disable-next-line import/first -- must be imported after the mock above
import {
  saveDailyAgreement,
  saveHourlyAgreement,
} from '../../src/shared/database/agreement'

const agreement = { validated: 900, missed: 0, incomplete: false }

describe('agreement writes are awaited', () => {
  beforeEach(() => {
    landed = false
  })

  it('saveHourlyAgreement resolves after its insert has landed', async () => {
    await saveHourlyAgreement({
      main_key: 'nHMasterKey',
      start: new Date(0),
      agreement,
    })
    expect(landed).toBe(true)
  })

  it('saveDailyAgreement resolves after its insert has landed', async () => {
    await saveDailyAgreement({
      main_key: 'nHMasterKey',
      day: new Date(0),
      agreement,
    })
    expect(landed).toBe(true)
  })
})
