/* Presentation labels for domain values, from the registry in data/venues.ts. Kept out of the data model on purpose. */
import { KNOWN_CATEGORIES, categoryColor, venueName } from './venues'
import type { Category } from './types'

/** Venue display names by id. Unknown ids fall back to the id itself (see venueName). */
export const PLATFORM_NAME: Record<string, string> = new Proxy({}, { get: (_t, id) => (typeof id === 'string' ? venueName(id) : undefined) })
/** The bundled sample's categories, for fixture data. Pages list categories from the data (orderCategories). */
export const CATEGORIES: Category[] = [...KNOWN_CATEGORIES]
/** Category colors by label. Unknown categories get a stable color from a bounded palette (categoryColor). */
export const CAT_COLOR: Record<string, string> = new Proxy({}, { get: (_t, c) => (typeof c === 'string' ? categoryColor(c) : undefined) })
