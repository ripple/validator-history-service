import { destroy, query, setupTables } from '../../src/shared/database'
import { reconcileEnabledAmendments } from '../../src/shared/database/amendments'
import { AmendmentStatus } from '../../src/shared/types'

// An amendment VHS watched reach majority but whose EnableAmendment ledger it
// never saw: the row exists with no enable record (DGE-9689).
const MISSED_ENABLE =
  '89B634EF58F194A5BFE76F2E4CD82089C98DBA5C49BEAB44CEFB0460C2F52F9E'
// An amendment enabled on a previous chain, still carrying that chain's enable
// record after the network was reset.
const STALE_ENABLE =
  'DAF3A6EB04FA5DC51E8E4F23E9B7022B693EFA636F23F22664746C77B5786B23'
// An amendment the Amendments ledger object lists that VHS has no row for.
const UNKNOWN =
  '32A122F1352A4C7B3A6D790362CC34749C5E57FCE896377BFDC6CCD14F6CD627'

/**
 * Read a single amendment status row.
 *
 * @param amendmentId - The amendment id.
 * @param networks - The network.
 * @returns The row, or undefined when there is none.
 */
async function readStatus(
  amendmentId: string,
  networks: string,
): Promise<AmendmentStatus | undefined> {
  return (await query('amendments_status')
    .select('*')
    .where({ amendment_id: amendmentId, networks })
    .first()) as AmendmentStatus | undefined
}

describe('reconcileEnabledAmendments', () => {
  beforeAll(async () => {
    await setupTables()
  })

  afterAll(async () => {
    await destroy()
  })

  beforeEach(async () => {
    await query('amendments_status').delete('*')
    await query('amendments_status').insert([
      {
        amendment_id: MISSED_ENABLE,
        networks: 'dev',
        ledger_index: null,
        tx_hash: null,
        date: null,
        eta: null,
        enabled: false,
      },
      {
        amendment_id: STALE_ENABLE,
        networks: 'dev',
        ledger_index: 7115265,
        tx_hash:
          'CA4562711E4679FE9317DD767871E90A404C7A8B84FAFD35EC2CF0231F1F6DAF',
        date: new Date('2023-09-19T00:00:00.000Z'),
        eta: null,
        enabled: true,
      },
      {
        amendment_id: STALE_ENABLE,
        networks: 'main',
        ledger_index: 84206081,
        tx_hash:
          'CA4562711E4679FE9317DD767871E90A404C7A8B84FAFD35EC2CF0231F1F6DAF',
        date: new Date('2023-11-27T14:44:30.000Z'),
        eta: null,
        enabled: true,
      },
    ])
  })

  afterEach(async () => {
    await query('amendments_status').delete('*')
  })

  test('marks an amendment enabled when its EnableAmendment ledger was missed', async () => {
    await reconcileEnabledAmendments([MISSED_ENABLE], 'dev')

    const row = await readStatus(MISSED_ENABLE, 'dev')

    expect(row?.enabled).toBe(true)
    // The ledger object says whether, never when: there is no enable record to
    // invent here.
    expect(row?.tx_hash).toBe(null)
    expect(row?.ledger_index).toBe(null)
    expect(row?.date).toBe(null)
  })

  test('keeps the enable record of an amendment that is still enabled', async () => {
    await reconcileEnabledAmendments([MISSED_ENABLE, STALE_ENABLE], 'dev')

    const row = await readStatus(STALE_ENABLE, 'dev')

    expect(row?.enabled).toBe(true)
    expect(row?.tx_hash).toBe(
      'CA4562711E4679FE9317DD767871E90A404C7A8B84FAFD35EC2CF0231F1F6DAF',
    )
    expect(row?.ledger_index).toBe(7115265)
  })

  test('clears a stale enable record left by a previous chain', async () => {
    await reconcileEnabledAmendments([MISSED_ENABLE], 'dev')

    const row = await readStatus(STALE_ENABLE, 'dev')

    expect(row?.enabled).toBe(false)
    expect(row?.tx_hash).toBe(null)
    expect(row?.ledger_index).toBe(null)
    expect(row?.date).toBe(null)
  })

  test('inserts an amendment the ledger object lists and the database lacks', async () => {
    await reconcileEnabledAmendments([UNKNOWN], 'dev')

    const row = await readStatus(UNKNOWN, 'dev')

    expect(row?.enabled).toBe(true)
    expect(row?.tx_hash).toBe(null)
  })

  test('leaves other networks untouched', async () => {
    await reconcileEnabledAmendments([MISSED_ENABLE], 'dev')

    const row = await readStatus(STALE_ENABLE, 'main')

    expect(row?.enabled).toBe(true)
    expect(row?.tx_hash).toBe(
      'CA4562711E4679FE9317DD767871E90A404C7A8B84FAFD35EC2CF0231F1F6DAF',
    )
  })

  test('an empty list is a failed read and changes nothing', async () => {
    await reconcileEnabledAmendments([], 'dev')

    const missed = await readStatus(MISSED_ENABLE, 'dev')
    const stale = await readStatus(STALE_ENABLE, 'dev')

    expect(missed?.enabled).toBe(false)
    expect(stale?.enabled).toBe(true)
    expect(stale?.tx_hash).toBe(
      'CA4562711E4679FE9317DD767871E90A404C7A8B84FAFD35EC2CF0231F1F6DAF',
    )
  })

  test('an undefined network changes nothing', async () => {
    await reconcileEnabledAmendments([MISSED_ENABLE], undefined)

    const row = await readStatus(MISSED_ENABLE, 'dev')

    expect(row?.enabled).toBe(false)
  })
})
