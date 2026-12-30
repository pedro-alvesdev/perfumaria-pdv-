// =============================================================================
// Configuração pública do Supabase (NUNCA colocar service_role aqui!)
// =============================================================================

export const SUPABASE_URL = 'https://auhddllvvichxdwwftpl.supabase.co';
export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF1aGRkbGx2dmljaHhkd3dmdHBsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg2NDcwNTEsImV4cCI6MjExNDIyMzA1MX0.yleEJds8cWzRpoDdGJMJYEmCHqUASGIlHzpNJ3uwIC8';
export const DB_SCHEMA = 'perfumaria';
export const OWNER_EMAIL = 'iraneide@local.com';

// Timeout curto (3s) para consulta automática de EAN em códigos novos
export const EAN_LOOKUP_TIMEOUT_MS = 3000;

export function isSupabaseConfigured() {
  return (
    Boolean(SUPABASE_URL) &&
    Boolean(SUPABASE_ANON_KEY) &&
    !SUPABASE_URL.includes('SEU-PROJETO') &&
    !SUPABASE_ANON_KEY.includes('SUA-ANON-KEY')
  );
}
