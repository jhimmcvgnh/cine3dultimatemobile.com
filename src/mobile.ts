export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false
  const ua = navigator.userAgent || ''
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
  const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  return isMobileUa || isCoarse || window.innerWidth <= 820
}

export function supportsScreenShare(): boolean {
  if (typeof navigator === 'undefined') return false
  // Android WebView / mobile browsers do not support getDisplayMedia
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')) return false
  return typeof navigator.mediaDevices?.getDisplayMedia === 'function'
}
