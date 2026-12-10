/* Whether the backend serves the public read-only demo (`product-capabilities.readOnlyDemo`). Read once per page load.
   Persistence actions (save, rename, duplicate, rebase, paper, delete) are hidden in that mode instead of failing
   with 403; computations that store nothing stay available. */
import { useEffect, useState } from 'react'
import { backendRequest } from '../data/liveWorkspace'

let cached: Promise<boolean> | null = null
export const readOnlyDemo = () => (cached ??= backendRequest('product-capabilities').then(
  (v) => (v as { readOnlyDemo?: boolean } | null)?.readOnlyDemo === true,
  () => { cached = null; return false }))
export function useReadOnlyDemo() {
  const [ro, setRo] = useState(false)
  useEffect(() => { let on = true; void readOnlyDemo().then((v) => on && setRo(v)); return () => { on = false } }, [])
  return ro
}
