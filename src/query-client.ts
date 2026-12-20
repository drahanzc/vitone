import { QueryClient } from '@tanstack/react-query'

/**
 * Shared API cache. Reopening a page shows the cached response straight away and only refetches
 * once it is older than `staleTime`. Anything that changes a report must invalidate its queries.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
})
