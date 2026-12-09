// Mirrors rippled's AmendmentTable (kAmendmentMajorityCalcThreshold = 80/100):
//
//   threshold_ = max(1, (trustedValidations * 80) / 100)   // integer division
//   passes     = votes > threshold_   (votes >= threshold_ when only 1 trusted)
//
// So the number of votes an amendment actually needs is floor(0.8 * n) + 1,
// not ceil(0.8 * n): with 35 trusted validators rippled needs 29 votes, not 28.
const MAJORITY_NUMERATOR = 4
const MAJORITY_DENOMINATOR = 5

/**
 * Number of trusted votes an amendment needs to gain majority.
 *
 * @param trusted - Number of trusted validators on the network.
 * @returns The minimum number of votes for the amendment to pass.
 */
export function votesNeededForMajority(trusted: number): number {
  if (trusted <= 0) {
    return 0
  }
  const threshold = Math.max(
    1,
    Math.floor((trusted * MAJORITY_NUMERATOR) / MAJORITY_DENOMINATOR),
  )
  // A lone trusted validator is rippled's one `>=` exception.
  return trusted === 1 ? threshold : threshold + 1
}

/**
 * Formats the threshold shown by the amendments vote endpoint.
 *
 * @param trusted - Number of trusted validators on the network.
 * @returns `<votes needed>/<trusted validators>`, e.g. `29/35`.
 */
export function formatThreshold(trusted: number): string {
  return `${votesNeededForMajority(trusted)}/${trusted}`
}
