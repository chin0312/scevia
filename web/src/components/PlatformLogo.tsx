/* Official platform marks, drawn from the venues' own brand files (mark only, official proportions):
   - Polymarket icon: Wikimedia Commons “Polymarket.svg” (source polymarket.com).
   - Kalshi “K”: Wikimedia Commons “Kalshi-logo-2026.svg” (source kalshi.com/brandkit).
   - Jupiter: “JupiterLogo/logo-bright.svg” from Jupiter's brand kit (developers.jup.ag/docs/resources/brand-kit).
   - Hyperliquid blob: “Hyperliquid_Blob_Green.svg” from the Hyperliquid brand kit (hyperliquid.gitbook.io/hyperliquid-docs/brand-kit).
   The marks identify the venue a position trades on; they don't imply endorsement or a partnership.
   Colours come from design tokens (--color-platform-*). Unknown venues get a neutral initials badge. */
import { useId } from 'react'
import type { Platform } from '../data/types'
import { venueInfo } from '../data/venues'

const POLY_ICON = 'M136.267 152.495C136.267 159.76 136.267 163.392 133.891 165.192C131.516 166.993 128.019 166.012 121.024 164.049L8.63192 132.51C4.41793 131.328 2.31093 130.737 1.09248 129.129C-0.125977 127.522 -0.125977 125.333 -0.125977 120.957V47.0434C-0.125977 42.6667 -0.125977 40.4783 1.09248 38.8709C2.31093 37.2634 4.41792 36.6722 8.63191 35.4897L121.024 3.95096C128.019 1.98834 131.516 1.00703 133.891 2.80771C136.267 4.60839 136.267 8.24049 136.267 15.5047V152.495ZM27.9043 122.228L120.966 148.345V96.1133L27.9043 122.228ZM15.1738 110.111L108.217 84L15.1738 57.8887V110.111ZM27.9033 45.7725L120.966 71.8877V19.6553L27.9033 45.7725Z'
const KALSHI_K = 'M105.23 105.628L179.66 222.61H115.118L54.3009 121.934V222.61H0V3.38607H54.3009V99.102L119.464 3.38607H177.489L105.23 105.628Z'
const JUP_ARCS = [
  'M26.1464 199.614C36.7084 214.305 50.2565 226.598 65.9023 235.686C81.5482 244.774 98.9383 250.452 116.932 252.348C107.675 238.417 94.218 225.6 77.4183 215.842C60.6186 206.084 42.8275 200.754 26.1464 199.614Z',
  'M99.9925 176.988C67.6261 158.185 32.5947 153.393 7.52861 161.858C9.94843 169.856 13.1398 177.599 17.0576 184.979C38.8358 184.475 62.6138 190.39 84.7394 203.241C106.865 216.092 123.787 233.828 134.143 253C142.499 252.743 150.811 251.679 158.963 249.822C153.896 223.858 132.35 195.796 99.9925 176.988Z',
  'M254.229 100.663C250.113 83.925 242.668 68.1877 232.336 54.3909C222.004 40.5942 208.997 29.0209 194.093 20.3621C179.189 11.7034 162.693 6.13675 145.59 3.99461C128.487 1.85247 111.128 3.17875 94.5489 7.89426C122.246 11.2839 152.99 21.6814 183.14 39.1972C213.291 56.7129 237.573 78.2665 254.229 100.663Z',
  'M213.93 162.049C199.753 138.505 175.467 115.959 145.55 98.5793C115.632 81.1992 84.0242 71.2719 56.5727 70.6152C32.4219 70.0432 14.296 77.0639 6.85584 89.8723C6.81347 89.9486 6.75415 90.0206 6.70754 90.0969C6.0381 92.4992 5.46187 94.9058 4.93648 97.3209C15.3256 93.2195 27.3629 90.9358 40.7476 90.6816C70.5124 90.1223 103.824 99.6428 134.563 117.502C165.302 135.361 190.093 159.592 204.346 185.717C210.736 197.488 214.723 209.076 216.303 220.147C218.142 218.503 219.947 216.804 221.697 215.037C221.743 214.957 221.773 214.872 221.82 214.787C229.26 201.966 226.383 182.747 213.93 162.049Z',
  'M122.788 137.754C76.9736 111.137 26.3458 106.968 2 125.543C2.04782 131.357 2.49231 137.161 3.3304 142.915C10.4921 140.744 17.8732 139.377 25.3373 138.839C52.5431 136.792 82.5368 144.372 109.755 160.193C136.974 176.014 158.43 198.326 170.132 222.956C173.367 229.703 175.834 236.792 177.488 244.09C182.902 241.967 188.167 239.48 193.245 236.646C197.321 206.292 168.616 164.375 122.788 137.754Z',
  'M237.496 122.641C223.158 99.1218 198.659 76.5132 168.53 59.0187C138.401 41.5241 106.67 31.4401 79.1295 30.6308C58.1352 30.0249 41.8736 35.1135 33.4419 44.7273C68.4522 38.7955 114.631 48.7651 159.391 74.7676C204.15 100.77 235.699 135.954 247.876 169.303C252.05 157.224 248.419 140.577 237.496 122.641Z',
]
const HL_BLOB = 'M175.11589,99.27891c0,49.46366-30.3687,65.33789-46.47302,51.30413-13.11357-11.5031-17.02471-35.88989-36.81018-38.42055-25.07698-2.99085-27.37764,30.36839-43.94216,30.36839-19.3254,0-23.00642-27.83773-23.00642-42.33179,0-14.72405,4.14115-34.73961,20.47565-34.73961,19.09528,0,20.24566,28.75802,44.17226,27.14754,23.69661-1.61047,24.1567-31.51877,39.80103-44.17224,13.57335-11.27313,45.78283.69019,45.78283,50.84413Z'

function Jupiter() {
  const id = useId()
  return (
    <svg viewBox="0 0 256 256" width="72%" height="72%" aria-hidden="true">
      <defs><linearGradient id={id} x1="169.969" y1="53.7813" x2="54.0834" y2="253" gradientUnits="userSpaceOnUse">
        <stop offset="0" style={{ stopColor: 'var(--color-platform-jupiter-start)' }} /><stop offset="1" style={{ stopColor: 'var(--color-platform-jupiter)' }} />
      </linearGradient></defs>
      {JUP_ARCS.map((d) => <path key={d.slice(0, 12)} d={d} fill={`url(#${id})`} />)}
    </svg>
  )
}

const CLASS: Record<string, string> = { polymarket: 'pm', kalshi: 'ks', jupiter: 'jup', hyperliquid: 'hyp' }

/** Compact square badge (22px by default) used next to positions, events, accounts and filters. */
export function PlatformBadge({ p, size = 22 }: { p: Platform; size?: number }) {
  const v = venueInfo(p)
  // Venues without a registered mark get a neutral badge with their initials (no invented branding).
  const initials = v.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
  return (
    <span className={`plat ${(v.logo && CLASS[v.logo]) ?? 'other'}`} title={v.name} role="img" aria-label={v.name} style={{ width: size, height: size }}>
      {v.logo === 'polymarket'
        ? <svg viewBox="-18 -12 173 192" width="66%" height="66%" aria-hidden="true"><path d={POLY_ICON} fill="currentColor" /></svg>
        : v.logo === 'kalshi'
          ? <svg viewBox="-30 -10 240 245" width="58%" height="58%" aria-hidden="true"><path d={KALSHI_K} fill="currentColor" /></svg>
          : v.logo === 'jupiter' ? <Jupiter />
            : v.logo === 'hyperliquid'
              ? <svg viewBox="12 12 176 176" width="80%" height="80%" aria-hidden="true"><path d={HL_BLOB} fill="currentColor" /></svg>
              : <span aria-hidden="true">{initials}</span>}
    </span>
  )
}
