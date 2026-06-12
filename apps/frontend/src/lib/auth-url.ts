export function getAuthAppUrl() {
  const appUrl = import.meta.env.VITE_WORKOS_APP_URL

  if (!appUrl) {
    throw new Error('VITE_WORKOS_APP_URL is required')
  }

  return appUrl.replace(/\/$/, '')
}
