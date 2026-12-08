import { Decimal } from 'decimal.js'

const D = Decimal.clone({ precision: 60 })
const boundaries = ['0', '0.1', '0.2', '0.4', '0.6', '0.8', '0.9', '1']
export function calibrateBinaryReferences(samples: Array<{ referencePrice: string; selectedOutcomeOccurred: boolean }>) {
  const bins = boundaries.slice(0, -1).map((lower, i) => {
    const upper = boundaries[i + 1]!
    const rows = samples.filter(({ referencePrice }) => {
      const value = new D(referencePrice)
      return value.gte(lower) && (i === 6 ? value.lte(upper) : value.lt(upper))
    })
    const mean = rows.length ? rows.reduce((sum, row) => sum.plus(row.referencePrice), new D(0)).div(rows.length) : null
    const frequency = rows.length ? new D(rows.filter((row) => row.selectedOutcomeOccurred).length).div(rows.length) : null
    return { lower, upper, upperInclusive: i === 6, sampleCount: rows.length, meanReference: mean?.toFixed() ?? null,
      resolutionFrequency: frequency?.toFixed() ?? null, gap: mean !== null && frequency !== null ? frequency.minus(mean).toFixed() : null }
  })
  return { bins, sampleCount: samples.length,
    brierScore: samples.length ? samples.reduce((sum, row) => sum.plus(new D(row.referencePrice)
      .minus(row.selectedOutcomeOccurred ? 1 : 0).pow(2)), new D(0)).div(samples.length).toFixed() : null }
}
