import { PWA_ASSETS } from './pwa-assets'

export default function servePwaAsset(
  pathname: string,
  method: string,
): Response | null {
  if (method !== 'GET' && method !== 'HEAD') {
    return null
  }
  const asset = PWA_ASSETS[pathname]
  if (!asset) {
    return null
  }
  const headers = {
    'content-type': asset.type,
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  }
  if (method === 'HEAD') {
    return new Response(null, { headers })
  }
  if (asset.encoding === 'utf8') {
    return new Response(asset.body, { headers })
  }
  const binary = atob(asset.body)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Response(bytes, { headers })
}
