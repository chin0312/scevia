import { Decimal } from 'decimal.js'

const D = Decimal.clone({ precision: 60 })
type Composition = {
  rows: Array<{ id: string; knownValue: string }>
  mappingCoverage: { unmappedKnownValue: string; unmappedHoldings: number }
}
export function weightedOverlap(left: Composition, right: Composition, leftUnmarked: number, rightUnmarked: number) {
  const prepare = (composition: Composition) => {
    const mapped = new Map(composition.rows.map((row) => [row.id, new D(row.knownValue)]))
    const unmapped = new D(composition.mappingCoverage.unmappedKnownValue)
    const denominator = [...mapped.values()].reduce((total, value) => total.plus(value), unmapped)
    return { mapped, unmapped, denominator }
  }
  const a = prepare(left)
  const b = prepare(right)
  const available = a.denominator.gt(0) && b.denominator.gt(0)
  const ids = [...new Set([...a.mapped.keys(), ...b.mapped.keys()])].sort()
  const rows = available ? ids.map((id) => {
    const leftWeight = (a.mapped.get(id) ?? new D(0)).div(a.denominator)
    const rightWeight = (b.mapped.get(id) ?? new D(0)).div(b.denominator)
    return { id, leftWeight: leftWeight.toFixed(), rightWeight: rightWeight.toFixed(),
      sharedWeight: D.min(leftWeight, rightWeight).toFixed() }
  }) : []
  const shared = rows.reduce((total, row) => total.plus(row.sharedWeight), new D(0))
  const coverage = (side: typeof a, composition: Composition, sharedWeight: Decimal, unmarkedHoldings: number) => {
    const unmatched = side.denominator.gt(0) ? side.denominator.minus(side.unmapped).div(side.denominator).minus(sharedWeight) : null
    return { markedDenominator: side.denominator.toFixed(), unmarkedHoldings,
      unmappedHoldings: composition.mappingCoverage.unmappedHoldings, unmappedKnownValue: side.unmapped.toFixed(),
      unmatchedMappedWeight: available ? unmatched?.toFixed() ?? null : null }
  }
  return { ratio: available ? shared.toFixed() : null, methodology: 'sum_minimum_weights_on_selected_marked_positions',
    coverage: !available ? 'unavailable' : leftUnmarked || rightUnmarked || left.mappingCoverage.unmappedHoldings
      || right.mappingCoverage.unmappedHoldings ? 'comparable_known_subset' : 'selected_marked_scope',
    left: coverage(a, left, shared, leftUnmarked), right: coverage(b, right, shared, rightUnmarked), rows }
}
