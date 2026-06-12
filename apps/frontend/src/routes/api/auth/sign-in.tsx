import { createFileRoute } from '@tanstack/react-router'
import { getSignInUrl } from '@workos/authkit-tanstack-react-start'

export const Route = createFileRoute('/api/auth/sign-in')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const requestUrl = new URL(request.url)
        const returnPathname = requestUrl.searchParams.get('returnPathname')
        const url = await getSignInUrl(
          returnPathname ? { data: { returnPathname } } : undefined,
        )

        return new Response(null, {
          status: 307,
          headers: { Location: url },
        })
      },
    },
  },
})
