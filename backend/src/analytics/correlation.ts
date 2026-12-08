import { Decimal } from 'decimal.js'

const D = Decimal.clone({ precision: 60 })
type Change = 'price_change' | 'percentage_return'
export function alignedCorrelation(left: Array<string | null>, right: Array<string | null>, transformation: Change) {
  const change = (previous: string | null, current: string | null) => previous === null || current === null ? null
    : transformation === 'price_change' ? new D(current).minus(previous)
      : new D(previous).gt(0) ? new D(current).div(previous).minus(1) : null
  const pairs = left.slice(1).flatMap((point, index) => {
    const x = change(left[index]!, point)
    const y = change(right[index]!, right[index + 1]!)
    return x === null || y === null ? [] : [{ x, y, index: index + 1 }]
  })
  const eligible = pairs.length
  if (eligible < 3) return { coefficient: null, eligible, reason: 'insufficient_paired_changes', firstIndex: null, lastIndex: null }
  const mean = (key: 'x' | 'y') => pairs.reduce((sum, row) => sum.plus(row[key]), new D(0)).div(eligible)
  const xMean = mean('x'), yMean = mean('y')
  let cross = new D(0), xSquares = new D(0), ySquares = new D(0)
  for (const { x, y } of pairs) {
    const dx = x.minus(xMean), dy = y.minus(yMean)
    cross = cross.plus(dx.mul(dy))
    xSquares = xSquares.plus(dx.pow(2))
    ySquares = ySquares.plus(dy.pow(2))
  }
  const denominator = xSquares.mul(ySquares).sqrt()
  return { coefficient: denominator.isZero() ? null : D.max(-1, D.min(1, cross.div(denominator))).toFixed(),
    eligible, reason: denominator.isZero() ? 'constant_change_series' : null,
    firstIndex: pairs[0]!.index, lastIndex: pairs.at(-1)!.index }
}
