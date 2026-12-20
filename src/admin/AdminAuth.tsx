import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { loginCenter, readCenterSession, restoreCenterSession, revokeCenterSession, writeCenterSession, type CenterSession } from './admin-api'

import { CenterAuthContext } from './center-auth-context'
import { queryClient } from '../query-client'

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<CenterSession | null>(() => readCenterSession())
  // True until the refresh cookie has been tried, so a reload or a new tab is not sent to the login page first.
  const [restoring, setRestoring] = useState(() => readCenterSession() === null)

  useEffect(() => {
    if (!restoring) return
    let active = true
    void restoreCenterSession().then(restored => {
      if (!active) return
      if (restored) setSession(restored)
      setRestoring(false)
    })
    return () => { active = false }
  }, [restoring])

  const updateSession = useCallback((next: CenterSession | null) => {
    writeCenterSession(next)
    // Cached responses belong to the signed-in center; never show them to the next account.
    if (!next) queryClient.clear()
    setSession(next)
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    const next = await loginCenter(email, password)
    setSession(next)
  }, [])

  const signOut = useCallback(async () => {
    try {
      await revokeCenterSession()
    } catch {
      // Local credentials must still be cleared if revocation is unavailable.
    } finally {
      updateSession(null)
    }
  }, [updateSession])

  const value = useMemo(
    () => ({ session, restoring, updateSession, signIn, signOut }),
    [session, restoring, updateSession, signIn, signOut],
  )

  return <CenterAuthContext.Provider value={value}>{children}</CenterAuthContext.Provider>
}
