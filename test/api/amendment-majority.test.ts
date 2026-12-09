import {
  formatThreshold,
  votesNeededForMajority,
} from '../../src/api/routes/v1/amendment-majority'

describe('votesNeededForMajority', () => {
  // rippled: threshold = max(1, floor(n * 4 / 5)); passes when votes > threshold
  // (votes >= threshold when n == 1).
  test.each([
    [0, 0],
    [1, 1],
    [2, 2],
    [5, 5],
    [10, 9],
    [33, 27],
    [34, 28],
    [35, 29],
    [36, 29],
    [40, 33],
  ])('%i trusted validators need %i votes', (trusted, needed) => {
    expect(votesNeededForMajority(trusted)).toBe(needed)
  })

  test('needs strictly more than 80% when n is a multiple of 5', () => {
    // ceil(0.8 * 35) = 28 is exactly 80%, which rippled does not accept.
    expect(votesNeededForMajority(35) / 35).toBeGreaterThan(0.8)
  })
})

describe('formatThreshold', () => {
  test('formats as needed/total', () => {
    expect(formatThreshold(35)).toBe('29/35')
    expect(formatThreshold(34)).toBe('28/34')
  })
})
