import { db, getNetworks, query } from '../../../shared/database'
import { AgreementScore } from '../../../shared/types'

export const CACHE_INTERVAL_MILLIS = 60 * 1000
export const FLAG_LEDGER_POLL_MILLIS = 10 * 1000

// One value per network that changes on every ballot write. Ballots and
// server versions are only written from validations of the ledger before a
// flag ledger, so a change here means that data is new.
let ballotState = ''

export interface ApiCache {
  time: number
  ballotState: string
}

/**
 * Reads the ballot state for each network. The poll runs every
 * FLAG_LEDGER_POLL_MILLIS; this is one aggregate over `ballot`, which has one
 * row per validator.
 *
 * @returns Void.
 */
export async function updateBallotState(): Promise<void> {
  const rows = (await query('ballot')
    .join('validators', 'validators.signing_key', 'ballot.signing_key')
    .select(
      'validators.networks',
      db().raw('SUM(CAST(ballot.ledger_index AS BIGINT)) AS total'),
    )
    .groupBy('validators.networks')
    .orderBy('validators.networks')) as Array<{
    networks: string | null
    total: string
  }>
  ballotState = rows
    .map((row) => `${row.networks ?? ''}:${row.total}`)
    .join(',')
}

/**
 * Gets the ballot state. Read it before a cache query, so a ballot written
 * during the query marks the cache stale.
 *
 * @returns The current ballot state.
 */
export function getBallotState(): string {
  return ballotState
}

/**
 * Checks if a cache is older than the TTL or older than the newest ballots.
 *
 * @param cache - The cache to check.
 * @returns True if the cache must be refreshed.
 */
export function isStale(cache: ApiCache): boolean {
  return (
    Date.now() - cache.time > CACHE_INTERVAL_MILLIS ||
    cache.ballotState !== ballotState
  )
}

// Agreement rows are keyed by `master_key ?? signing_key` (see
// `saveDailyAgreement` in the connection-manager), so reads must join on that
// same effective key. Validators that never published a manifest have a null
// `master_key` and are only reachable by signing key.
export const EFFECTIVE_KEY =
  'COALESCE(validators.master_key, validators.signing_key)'

// A validator we have actually placed on a network or a chain.
//
// Dev receives a flood of fabricated validations - tens of thousands of
// distinct keys all reporting ledger index 1000000, each with a different
// ledger hash - and none of them ever get a network, a chain, a manifest or an
// agreement score. Side-chain validators often have a chain but no network, so
// both columns count.
export const ON_A_NETWORK = `(
  validators.networks IS NOT NULL
  OR validators.chain IS NOT NULL
)`

// Matches a validator by either of its keys.
//
// `validators.master_key` is authoritative: the write path no longer nulls it
// and `updateValidatorMasterKeys` backfills it from `manifests`, so reads never
// need to consult `manifests` themselves. Do NOT reintroduce a per-row manifest
// lookup here - as a correlated subquery in a list endpoint's select list it
// caused two outages (full scan of ~200k rows per row with a null master_key).
export const MATCHES_PUBLIC_KEY = `(
  validators.master_key = ?
  OR validators.signing_key = ?
)`

/**
 * Formats agreement score for response.
 *
 * @param agreement - Agreement Score.
 * @returns Response based on agreement score.
 */
export function formatAgreementScore(agreement: AgreementScore): {
  missed: number
  total: number
  score: string
  incomplete: boolean
} {
  const { validated, missed, incomplete } = agreement
  const total = missed + validated

  const score = total === 0 ? 0 : validated / total

  return {
    missed,
    total,
    score: score.toFixed(5),
    incomplete,
  }
}

/**
 * Formats amendments from string to list.
 *
 * @param amendmentsDb - Amendments string from database.
 * @returns A list of amendments.
 */
export async function formatAmendments(
  amendmentsDb: string,
): Promise<Array<{ id: string; name: string }>> {
  const res: Array<{ id: string; name: string }> = []
  const amendmentsList = amendmentsDb.split(',')
  await Promise.all(
    amendmentsList.map(async (amendment) => {
      const info = (await query('amendments_info')
        .select('id', 'name')
        .where('id', amendment)
        .first()) as { id: string; name: string }
      res.push(info)
    }),
  )
  return res
}

/**
 * Get param type from validator API call.
 *
 * @param param - The input parameter.
 * @returns The type of the input parameter (unl/networks/unknown).
 */
export async function getParamType(
  param: string | undefined,
): Promise<'networks' | 'unl' | undefined> {
  if (!param) {
    return undefined
  }
  const networksDb = await getNetworks()
  const networks = networksDb.map((network) => network.id)
  const unls: string[] = []
  networksDb.forEach((network) => {
    unls.push(...network.unls)
  })
  if (networks.includes(param)) {
    return 'networks'
  }
  if (unls.includes(param)) {
    return 'unl'
  }

  return undefined
}

/**
 * Get the chains associated with the given UNL.
 *
 * @param unl - The UNL of the chain.
 * @returns The chains associated with that UNL.
 */
export async function getChains(unl: string): Promise<string[] | undefined> {
  const results = (await query('validators')
    .select('chain')
    .distinct()
    .where('unl', unl)) as Array<{ chain: string }>
  return results.map((result) => result.chain)
}
