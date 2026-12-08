const aliases = {
  jupiter: ['JUPITER_API_KEY'],
  helius: ['HELIUS_API_KEY'],
  predexon: ['PREDEXON_DATA_API_KEY', 'PREDEXON_API_KEY'],
  coingecko: ['COINGECKO_PRO_API_KEY', 'COINGECKO_ANALYST_API_KEY', 'COINGECKO_API_KEY', 'COINGEKCO_API_KEY'],
  prediction: ['PREDICTION_COM_API_KEY', 'PREDICTION.COM_API_KEY', 'PREDICTION_HUNT_API_KEY', 'PREDICTION_API_KEY'],
} as const

export function providerCredential(provider: keyof typeof aliases, env: NodeJS.ProcessEnv = process.env) {
  const values = [...new Set(aliases[provider].flatMap((name) => {
    const value = env[name]?.trim()
    return value ? [value] : []
  }))]
  if (values.length > 1) throw new Error('Conflicting credential aliases for ' + provider)
  return values[0]
}
