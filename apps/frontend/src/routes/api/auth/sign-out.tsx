import { createFileRoute } from '@tanstack/react-router'
import { signOut } from '@workos/authkit-tanstack-react-start'
import { getAuthAppUrl } from '@/lib/auth-url'

export const Route = createFileRoute('/api/auth/sign-out')({
  loader: async () => {
    await signOut({ data: { returnTo: `${getAuthAppUrl()}/` } })
  },
})
