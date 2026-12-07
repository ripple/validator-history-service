/* eslint-disable max-lines -- Disable for this file. */
import { Request, Response } from 'express'

import { db, getNetworks, query } from '../../../shared/database'
import { Network } from '../../../shared/database/networks'
import { AmendmentStatus, AmendmentInfo } from '../../../shared/types'
import { fetchValidatorList, isEarlierVersion } from '../../../shared/utils'
import logger from '../../../shared/utils/logger'

import { formatThreshold } from './amendment-majority'
import { CACHE_INTERVAL_MILLIS } from './utils'

interface AmendmentsInfoResponse {
  result: 'success' | 'error'
  count: number
  amendments: AmendmentInfo[]
}

interface AmendmentsVoteResponse {
  result: 'success' | 'error'
  count: number
  amendments: Array<EnabledAmendmentInfo | AmendmentInVoting>
}

interface SingleAmendmentInfoResponse {
  result: 'success' | 'error'
  amendment: AmendmentInfo
}

interface CacheInfo {
  amendments: AmendmentInfo[]
  time: number
}

interface VotingValidators {
  signing_key: string
  ledger_index: string
  unl: boolean
}

interface AmendmentsInfoExtended extends AmendmentInfo {
  threshold: string
  consensus: string
  eta?: Date
}

interface AmendmentInVoting extends AmendmentsInfoExtended {
  voted: {
    count: number
    validators: VotingValidators[]
  }
}

interface AmendmentInVotingMap {
  [key: string]: Omit<AmendmentsInfoExtended, 'id'> & {
    validators: VotingValidators[]
  }
}

interface EnabledAmendmentInfo extends AmendmentInfo {
  ledger_index?: string
  tx_hash?: string
  date?: Date
}

interface BallotAmendmentDb {
  signing_key: string
  ledger_index: string
  amendments: string
  unl?: boolean
}

interface CacheVote {
  networks: Map<string, Array<EnabledAmendmentInfo | AmendmentInVoting>>
  time: number
}

// The published validator list changes rarely; no need to refetch it on every
// 60s vote-cache refresh.
const UNL_SIZE_CACHE_MILLIS = 10 * 60 * 1000

const log = logger({ name: 'api-amendments' })

const cacheInfo: CacheInfo = {
  amendments: [],
  time: Date.now(),
}

const cacheVote: CacheVote = {
  networks: new Map<string, Array<EnabledAmendmentInfo | AmendmentInVoting>>(),
  time: Date.now(),
}

const cacheEnabled = new Map<string, Set<string>>()

const cacheUnlSize = new Map<string, { size: number; time: number }>()

/**
 * Counts the validators the database has marked as members of a UNL. Fallback
 * only: it undercounts while a validator's rotated signing key has no row yet.
 *
 * @param unl - The UNL domain, as stored in validators.unl.
 * @returns The number of distinct validators on that UNL.
 */
async function countUnlValidatorsInDb(unl: string): Promise<number> {
  const result = (await query('validators')
    .select(
      db().raw('COUNT(DISTINCT COALESCE(master_key, signing_key)) AS count'),
    )
    .where('unl', unl)) as Array<{ count: number | string }>
  return Number(result[0].count)
}

/**
 * Size of a network's UNL, taken from its published validator list.
 *
 * Counting `validators` rows is unreliable: a row drops out whenever its
 * `networks` label is wrong or a rotated signing key has no row yet, which made
 * the denominator flap (33/34/35 on mainnet).
 *
 * @param network - The network.
 * @returns The number of validators on the network's UNL.
 */
export async function getUnlSize(network: Network): Promise<number> {
  const unl = network.unls[0]
  const cached = cacheUnlSize.get(network.id)
  if (cached && Date.now() - cached.time < UNL_SIZE_CACHE_MILLIS) {
    return cached.size
  }
  try {
    const blob = await fetchValidatorList(unl)
    const size = new Set(
      blob.validators.map((validator) => validator.validation_public_key),
    ).size
    cacheUnlSize.set(network.id, { size, time: Date.now() })
    return size
  } catch {
    // fetchValidatorList already logged the failure. A stale size is better
    // than a flapping one; the DB count is the last resort.
    if (cached) {
      return cached.size
    }
    return countUnlValidatorsInDb(unl)
  }
}

/**
 * Sort by rippled version callback function.
 *
 * @param prev - First callback param.
 * @param next - Second callback param.
 *
 * @returns 1 or -1.
 */
function sortByVersion(
  prev: AmendmentInfo | AmendmentInVoting,
  next: AmendmentInfo | AmendmentInVoting,
): number {
  if (isEarlierVersion(prev.rippled_version, next.rippled_version)) {
    return 1
  }
  return -1
}

/**
 * Updates amendments in info cache.
 *
 * @returns Void.
 */
async function cacheAmendmentsInfo(): Promise<void> {
  try {
    cacheInfo.amendments = (await query('amendments_info').select(
      '*',
    )) as AmendmentInfo[]
    cacheInfo.amendments.sort(sortByVersion)
    cacheInfo.time = Date.now()
  } catch (err: unknown) {
    log.error('Error getting amendments info from the database', err)
  }
}

void cacheAmendmentsInfo()

/**
 * Retrieves amendments enabled on a network.
 *
 * @param id - The network id.
 * @returns List of enabled amendments.
 */
async function getEnabledAmendments(
  id: string,
): Promise<EnabledAmendmentInfo[]> {
  const enabled = (await query('amendments_status')
    .leftJoin(
      'amendments_info',
      'amendments_status.amendment_id',
      'amendments_info.id',
    )
    .select(
      'amendments_status.amendment_id AS id',
      'amendments_status.ledger_index',
      'amendments_status.tx_hash',
      'amendments_status.date',
      'amendments_info.name',
      'amendments_info.rippled_version',
      'amendments_info.retired',
      'amendments_info.obsolete',
    )
    .where('amendments_status.networks', id)
    .whereNotNull('amendments_status.tx_hash')) as EnabledAmendmentInfo[]

  enabled.sort(sortByVersion)

  if (!cacheEnabled.has(id)) {
    cacheEnabled.set(id, new Set())
  }
  enabled.forEach((amendment: EnabledAmendmentInfo) => {
    cacheEnabled.get(id)?.add(amendment.id)
  })

  return enabled
}
/**
 * Adds a ballot into the amendments mapping.
 *
 * @param ballot - Amendment vote from a validator.
 * @param votingAmendments - Map of amendment to validators vote.
 */
function parseAmendmentVote(
  ballot: BallotAmendmentDb,
  votingAmendments: AmendmentInVotingMap,
): void {
  const amendmentsVoted = ballot.amendments ? ballot.amendments.split(',') : []
  amendmentsVoted.forEach((amendmentId: string) => {
    if (!(amendmentId in votingAmendments)) {
      votingAmendments[amendmentId] = {
        name: '',
        rippled_version: '',
        threshold: '',
        consensus: '',
        validators: [],
        retired: false,
        obsolete: false,
      }
    }
    votingAmendments[amendmentId].validators.push({
      signing_key: ballot.signing_key,
      ledger_index: ballot.ledger_index,
      unl: ballot.unl ?? false,
    })
  })
}

/**
 * Calculates the consensus data for an amendment in a network.
 *
 * @param votingMap -- The map of all voting amendments on the network.
 * @param amendment_id -- The id of the amendment.
 * @param totalUnl -- The number of validators on the network's UNL.
 */
function calculateConsensus(
  votingMap: AmendmentInVotingMap,
  amendment_id: string,
  totalUnl: number,
): void {
  const votedUNL = votingMap[amendment_id].validators.filter(
    (validator) => validator.unl,
  ).length

  votingMap[amendment_id].threshold = formatThreshold(totalUnl)
  votingMap[amendment_id].consensus = (votedUNL / totalUnl).toLocaleString(
    undefined,
    { style: 'percent', minimumFractionDigits: 2 },
  )
}

/**
 * Retrieves amendments in voting on a network.
 *
 * @param network - The network.
 * @returns List of amendments in voting.
 */
// eslint-disable-next-line max-lines-per-function, max-statements -- Disabled for this function.
export async function getVotingAmendments(
  network: Network,
): Promise<AmendmentInVoting[]> {
  const { id } = network
  const networkUnl = network.unls[0]
  // UNL membership decides which network a UNL validator votes on, not the
  // `networks` label: that label is overwritten by whichever connection relays
  // a validation first and can be wrong (e.g. a mainnet UNL validator tagged
  // 'test'). Validators on no UNL still fall back to the label.
  const inNetworks = (await query('ballot')
    .leftJoin('validators', 'ballot.signing_key', 'validators.signing_key')
    .select(
      'ballot.signing_key',
      'ballot.ledger_index',
      'ballot.amendments',
      'validators.unl',
    )
    .where((builder) => {
      void builder.where('validators.unl', networkUnl).orWhere((unlisted) => {
        void unlisted
          .whereNull('validators.unl')
          .andWhere('validators.networks', id)
      })
    })) as BallotAmendmentDb[]

  const totalUnl = await getUnlSize(network)

  // Get all supported amendments on this network that are not yet enabled (date IS NULL)
  const supportedAmendments = (await query('amendments_status')
    .select('*')
    .where('networks', id)
    .whereNull('date')) as AmendmentStatus[]

  const votingAmendments: AmendmentInVotingMap = {}

  inNetworks.forEach((val) => {
    parseAmendmentVote(val, votingAmendments)
  })

  // Add ETA for amendments that have reached majority
  for (const amendment of supportedAmendments) {
    if (amendment.amendment_id in votingAmendments && amendment.eta) {
      votingAmendments[amendment.amendment_id].eta = amendment.eta
    }
  }

  if (Date.now() - cacheInfo.time > CACHE_INTERVAL_MILLIS) {
    await cacheAmendmentsInfo()
  }

  // Enrich amendments that have votes with info from cache
  for (const amendment of cacheInfo.amendments) {
    if (amendment.id in votingAmendments) {
      votingAmendments[amendment.id].name = amendment.name
      votingAmendments[amendment.id].rippled_version = amendment.rippled_version
      votingAmendments[amendment.id].retired = amendment.retired
      votingAmendments[amendment.id].obsolete = amendment.obsolete
      calculateConsensus(votingAmendments, amendment.id, totalUnl)
    }
  }

  // Add supported amendments with zero votes (from amendments_status but not in ballot)
  addZeroVoteAmendments(votingAmendments, supportedAmendments, totalUnl)

  const res: AmendmentInVoting[] = []
  for (const [key, value] of Object.entries(votingAmendments)) {
    if (!cacheEnabled.get(id)?.has(key)) {
      res.push({
        id: key,
        name: value.name,
        rippled_version: value.rippled_version,
        retired: value.retired,
        obsolete: value.obsolete,
        threshold: value.threshold,
        consensus: value.consensus,
        eta: value.eta,
        voted: {
          count: value.validators.length,
          validators: value.validators,
        },
      })
    }
  }

  res.sort(sortByVersion)

  return res
}

/**
 * Add amendments that are supported on the network but have zero votes.
 *
 * @param votingMap - The map of voting amendments to add to.
 * @param supportedAmendments - The list of supported amendments from amendments_status.
 * @param totalUnl - The number of validators on the network's UNL.
 */
function addZeroVoteAmendments(
  votingMap: AmendmentInVotingMap,
  supportedAmendments: AmendmentStatus[],
  totalUnl: number,
): void {
  for (const status of supportedAmendments) {
    const amendmentId = status.amendment_id
    if (amendmentId in votingMap) {
      continue
    }
    const amendmentInfo = cacheInfo.amendments.find(
      (info) => info.id === amendmentId,
    )
    if (!amendmentInfo || amendmentInfo.retired || amendmentInfo.obsolete) {
      continue
    }
    // Add to voting map with zero votes
    votingMap[amendmentId] = {
      name: amendmentInfo.name,
      rippled_version: amendmentInfo.rippled_version ?? '',
      threshold: '',
      consensus: '',
      validators: [],
      retired: false,
      obsolete: false,
      eta: status.eta ?? undefined,
    }

    calculateConsensus(votingMap, amendmentId, totalUnl)
  }
}

/**
 * Updates amendments in voting cache.
 *
 * @returns Void.
 */
async function cacheAmendmentsVote(): Promise<void> {
  try {
    const networks = await getNetworks()
    networks.forEach(async (network) => {
      const enabled = await getEnabledAmendments(network.id)
      const voting = await getVotingAmendments(network)
      cacheVote.networks.set(network.id, enabled.concat(voting))
    })
    cacheVote.time = Date.now()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TODO: clean up
  } catch (err: any) {
    log.error(err)
  }
}

void cacheAmendmentsVote()
void cacheAmendmentsInfo()

/**
 * Handles Amendments Info request.
 *
 * @param _u - Unused express request.
 * @param res - Express response.
 */
export async function handleAmendmentsInfo(
  _u: Request,
  res: Response,
): Promise<void> {
  try {
    if (Date.now() - cacheInfo.time > CACHE_INTERVAL_MILLIS) {
      await cacheAmendmentsInfo()
    }
    const amendments: AmendmentInfo[] = cacheInfo.amendments
    const response: AmendmentsInfoResponse = {
      result: 'success',
      count: amendments.length,
      amendments,
    }
    res.status(200).send(response)
  } catch (err: unknown) {
    log.error('Error handleAmendmentsInfo: ', err)
    res.status(500).send({
      result: 'error',
      message: `internal error: ${(err as Error).message}`,
    })
  }
}

/**
 * Handles Amendment Info request.
 *
 * @param req - Express request.
 * @param res - Express response.
 */
export async function handleAmendmentInfo(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const { param } = req.params
    if (Date.now() - cacheInfo.time > CACHE_INTERVAL_MILLIS) {
      await cacheAmendmentsInfo()
    }
    const amendments: AmendmentInfo[] = cacheInfo.amendments.filter(
      (amend) => amend.name === param || amend.id === param,
    )
    if (amendments.length === 0) {
      log.error(
        `Error handleAmendmentInfo: amendment not found. amendment id/name = ${param}`,
      )
      res.status(404).send({
        result: 'error',
        message: "incorrect amendment's id/name",
      })
      return
    }
    if (amendments.length > 1) {
      log.error(
        `Error handleAmendmentInfo: there's a duplicate amendment's id/name on the server. amendment id/name = ${param}, amendments length = ${amendments.length}`,
      )
      res.status(404).send({
        result: 'error',
        message:
          "there's a duplicate amendment's id/name on the server, please try again later",
      })
      log.error("there's a duplicate amendment's id/name on the server", param)
      return
    }
    const response: SingleAmendmentInfoResponse = {
      result: 'success',
      amendment: amendments[0],
    }
    res.status(200).send(response)
  } catch (err: unknown) {
    log.error('Error handleAmendmentInfo: ', err)
    res.status(500).send({
      result: 'error',
      message: `internal error: ${(err as Error).message}`,
    })
  }
}

/**
 * Handles Amendments Voting request.
 *
 * @param req - Express request.
 * @param res - Express response.
 */
export async function handleAmendmentsVote(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const { network } = req.params
    if (Date.now() - cacheVote.time > CACHE_INTERVAL_MILLIS) {
      await cacheAmendmentsVote()
    }
    const networkVotes:
      Array<EnabledAmendmentInfo | AmendmentInVoting> | undefined =
      cacheVote.networks.get(network)
    if (networkVotes) {
      const response: AmendmentsVoteResponse = {
        result: 'success',
        count: networkVotes.length,
        amendments: networkVotes,
      }
      res.status(200).send(response)
    } else {
      log.error(
        `Error handleAmendmentsVote: network not found. network = ${network}`,
      )
      res.status(404).send({ result: 'error', message: 'network not found' })
    }
  } catch (err: unknown) {
    log.error('Error handleAmendmentsVote: ', err)
    res.status(500).send({
      result: 'error',
      message: `internal error: ${(err as Error).message}`,
    })
  }
}

/**
 * Handles Amendment Voting request.
 *
 * @param req - Express request.
 * @param res - Express response.
 */
export async function handleAmendmentVote(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const { network, identifier } = req.params
    if (Date.now() - cacheVote.time > CACHE_INTERVAL_MILLIS) {
      await cacheAmendmentsVote()
    }
    const networkVotes:
      Array<EnabledAmendmentInfo | AmendmentInVoting> | undefined =
      cacheVote.networks.get(network)
    if (networkVotes === undefined) {
      log.error(
        'Error handleAmendmentVote: network not found. network = ',
        network,
      )
      res.status(404).send({ result: 'error', message: 'network not found' })
    }

    const amendment = (
      networkVotes as Array<EnabledAmendmentInfo | AmendmentInVoting>
    ).filter((amend) => amend.id === identifier || amend.name === identifier)

    if (amendment.length > 0) {
      res.status(200).send({
        result: 'success',
        amendment: amendment[0],
      })
    } else {
      log.error(
        `Error handleAmendmentVote: amendment not found. network = ${network}, identifier = ${identifier}`,
      )
      res.status(404).send({
        result: 'error',
        message: 'amendment with id/name not found',
      })
    }
  } catch (err: unknown) {
    log.error('Error handleAmendmentVote: ', err)
    res.status(500).send({
      result: 'error',
      message: `internal error: ${(err as Error).message}`,
    })
  }
}
