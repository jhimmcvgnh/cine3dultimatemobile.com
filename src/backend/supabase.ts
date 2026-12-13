import type { SupabaseClient } from '@supabase/supabase-js'

// Public/anon Supabase credentials for Cine Ultimate (safe to ship in browser/APK;
// Row Level Security protects all user_entitlements and pix_payments records).
const DEFAULT_SUPABASE_URL = 'https://ivtpdmkyywoojbqnyusj.supabase.co'
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml2dHBkbWt5eXdvb2picW55dXNqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIwODUwNDgsImV4cCI6MjA5NzY2MTA0OH0.KZZ0MrtFp7bAzb2cBq0ysOXnQEUtvcGy0mof6hErAvg'

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || DEFAULT_SUPABASE_URL
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) || DEFAULT_SUPABASE_ANON_KEY

export const hasBackend = Boolean(url && key)

let client: Promise<SupabaseClient> | null = null
export function getSupabase() {
  if (!hasBackend) return null
  client ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    }),
  )
  return client
}
