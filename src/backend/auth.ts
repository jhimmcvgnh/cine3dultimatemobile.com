import type { SupabaseClient, User } from '@supabase/supabase-js'
import { getSupabase } from './supabase'

const TRIAL_PLAN_ID = 'trial_20d'
const TRIAL_DURATION_MS = 20 * 24 * 60 * 60 * 1000

export interface HostProfile {
  id: string
  email: string
  name: string
  planId: string
  isTrial: boolean
  trialDaysRemaining: number
}

export type AuthResult =
  | { ok: true; profile: HostProfile }
  | { ok: false; error: string }

interface EntitlementRow {
  email: string
  status: string | null
  user_id: string | null
  plan_id: string | null
  activated_at: string | null
  created_at: string | null
  payer_name: string | null
}

function evaluateEntitlement(row: EntitlementRow | null) {
  if (!row) {
    return { allowed: false, isTrial: false, trialExpired: false, trialDaysRemaining: 0 }
  }
  if (row.status === 'active') {
    return { allowed: true, isTrial: false, trialExpired: false, trialDaysRemaining: 0 }
  }
  if (row.plan_id === TRIAL_PLAN_ID) {
    const startMs = Date.parse(row.activated_at || row.created_at || '')
    if (Number.isFinite(startMs)) {
      const remainingMs = startMs + TRIAL_DURATION_MS - Date.now()
      if (remainingMs > 0) {
        const days = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)))
        return { allowed: true, isTrial: true, trialExpired: false, trialDaysRemaining: days }
      }
    }
    return { allowed: false, isTrial: true, trialExpired: true, trialDaysRemaining: 0 }
  }
  return { allowed: false, isTrial: false, trialExpired: false, trialDaysRemaining: 0 }
}

async function verifyHostEntitlement(supabase: SupabaseClient, user: User): Promise<AuthResult> {
  const email = (user.email || '').trim().toLowerCase()
  if (!email) {
    return { ok: false, error: 'Conta sem e-mail vinculado.' }
  }

  const { data, error } = await supabase
    .from('user_entitlements')
    .select('email, status, user_id, plan_id, activated_at, created_at, payer_name')
    .ilike('email', email)
    .limit(1)
    .maybeSingle<EntitlementRow>()

  if (error) {
    return {
      ok: false,
      error: 'Não foi possível validar sua assinatura no servidor. Verifique sua conexão e tente novamente.',
    }
  }

  const check = evaluateEntitlement(data ?? null)
  if (!check.allowed) {
    if (check.trialExpired) {
      return {
        ok: false,
        error: `Seu período de teste grátis de 20 dias para ${email} expirou. Conclua o pagamento no site oficial para liberar o acesso.`,
      }
    }
    return {
      ok: false,
      error: `Acesso negado: o e-mail ${email} não possui um pagamento aprovado ativo. Conclua o pagamento e crie sua conta host no Cine Ultimate.`,
    }
  }

  const metaName = typeof user.user_metadata?.name === 'string' ? user.user_metadata.name.trim() : ''
  const name = metaName || data?.payer_name?.trim() || email.split('@')[0]

  return {
    ok: true,
    profile: {
      id: user.id,
      email,
      name,
      planId: data?.plan_id || 'plano_unico_29',
      isTrial: check.isTrial,
      trialDaysRemaining: check.trialDaysRemaining,
    },
  }
}

export async function signInHostAccount(rawEmail: string, password: string): Promise<AuthResult> {
  const email = rawEmail.trim().toLowerCase()
  if (!email || !password) {
    return { ok: false, error: 'Informe seu Gmail e a senha da sua conta host.' }
  }

  const supabase = await getSupabase()
  if (!supabase) {
    return { ok: false, error: 'Banco de dados não configurado.' }
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error || !data.user) {
    const msg = (error?.message || '').toLowerCase()
    if (msg.includes('invalid login credentials')) {
      return {
        ok: false,
        error: 'E-mail ou senha incorretos. Use o Gmail e a senha criados no seu perfil host pós-pagamento.',
      }
    }
    return {
      ok: false,
      error: 'Falha ao conectar. Verifique seu e-mail, senha e conexão com a internet.',
    }
  }

  const ent = await verifyHostEntitlement(supabase, data.user)
  if (!ent.ok) {
    await supabase.auth.signOut().catch(() => {})
    return ent
  }

  return ent
}

export async function restoreHostSession(): Promise<HostProfile | null> {
  const supabase = await getSupabase()
  if (!supabase) return null

  const { data } = await supabase.auth.getSession()
  const user = data.session?.user
  if (!user) return null

  const ent = await verifyHostEntitlement(supabase, user)
  if (!ent.ok) {
    await supabase.auth.signOut().catch(() => {})
    return null
  }
  return ent.profile
}

export async function signOutHostAccount(): Promise<void> {
  const supabase = await getSupabase()
  if (!supabase) return
  await supabase.auth.signOut().catch(() => {})
}
