import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, DB_SCHEMA, OWNER_EMAIL, isSupabaseConfigured } from './config.js';

const REMEMBER_KEY = 'perfumaria_keep_connected';
const BIO_STORAGE_KEY = 'perfumaria_biometric_v1';
let supabaseInstance = null;

function createStorageAdapter() {
  return {
    getItem: (key) => {
      const keep = localStorage.getItem(REMEMBER_KEY) !== 'false';
      return keep ? localStorage.getItem(key) : sessionStorage.getItem(key);
    },
    setItem: (key, value) => {
      const keep = localStorage.getItem(REMEMBER_KEY) !== 'false';
      if (keep) {
        localStorage.setItem(key, value);
        sessionStorage.removeItem(key);
      } else {
        sessionStorage.setItem(key, value);
        localStorage.removeItem(key);
      }
    },
    removeItem: (key) => {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  };
}

export function formatAuthError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  if (msg.includes('invalid login credentials')) {
    return 'Senha incorreta. Confira a senha e tente novamente.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Conta ainda não confirmada no Supabase.';
  }
  if (msg.includes('too many requests') || msg.includes('rate limit')) {
    return 'Muitas tentativas seguidas. Aguarde alguns segundos e tente novamente.';
  }
  if (msg.includes('failed to fetch') || msg.includes('network')) {
    return 'Sem conexão com a internet. Verifique seu Wi-Fi ou 4G.';
  }
  if (msg.includes('refresh_token') || msg.includes('invalid refresh token') || msg.includes('session')) {
    return 'Sessão da digital expirou. Entre com a senha uma vez para reativar.';
  }
  if (err?.message) {
    return `Não foi possível entrar: ${err.message}`;
  }
  return 'Não foi possível fazer login. Tente novamente.';
}

export function getSupabase() {
  if (!isSupabaseConfigured()) return null;

  if (!supabaseInstance) {
    supabaseInstance = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      db: { schema: DB_SCHEMA },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storage: createStorageAdapter()
      }
    });
  }
  return supabaseInstance;
}

export async function getCurrentSession() {
  const client = getSupabase();
  if (!client) return null;
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (data.session) {
    syncBiometricRefreshToken(data.session);
  }
  return data.session;
}

export async function signInWithPasswordOnly(password, keepConnected = true) {
  const client = getSupabase();
  if (!client) {
    throw new Error('Supabase não configurado em js/config.js.');
  }

  localStorage.setItem(REMEMBER_KEY, keepConnected ? 'true' : 'false');

  const { data, error } = await client.auth.signInWithPassword({
    email: OWNER_EMAIL,
    password: String(password || '')
  });
  if (error) {
    throw new Error(formatAuthError(error));
  }
  syncBiometricRefreshToken(data.session);
  return data.session;
}

export async function signOut() {
  const client = getSupabase();
  if (!client) return;
  // Mantém o refresh_token válido no servidor se a digital estiver ativada
  const scope = hasBiometricEnabled() ? 'local' : 'global';
  const { error } = await client.auth.signOut({ scope });
  if (error) throw error;
}

export function onAuthChange(callback) {
  const client = getSupabase();
  if (!client) return { data: { subscription: { unsubscribe() {} } } };
  return client.auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED' && session) {
      syncBiometricRefreshToken(session);
    }
    callback(session);
  });
}

// =============================================================================
// Login por Digital / Biometria (WebAuthn Platform Authenticator)
// =============================================================================
function toBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let str = '';
  for (let i = 0; i < bytes.length; i++) {
    str += String.fromCharCode(bytes[i]);
  }
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(base64url) {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function readBiometricData() {
  try {
    return JSON.parse(localStorage.getItem(BIO_STORAGE_KEY) || 'null');
  } catch (_err) {
    return null;
  }
}

function saveBiometricData(data) {
  localStorage.setItem(BIO_STORAGE_KEY, JSON.stringify(data));
}

export function syncBiometricRefreshToken(session) {
  if (!session?.refresh_token) return;
  const bio = readBiometricData();
  if (bio && bio.credentialId) {
    saveBiometricData({ ...bio, refreshToken: session.refresh_token });
  }
}

export async function isBiometricSupported() {
  if (!window.PublicKeyCredential || !navigator.credentials) return false;
  if (!window.isSecureContext && location.hostname !== 'localhost') return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch (_err) {
    return false;
  }
}

export function hasBiometricEnabled() {
  const bio = readBiometricData();
  return Boolean(bio && bio.credentialId && bio.refreshToken);
}

export async function registerBiometric(session) {
  if (!session?.refresh_token) return false;
  const supported = await isBiometricSupported();
  if (!supported) return false;

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);

  const userId = new TextEncoder().encode(session.user?.id || OWNER_EMAIL);

  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'Iraneide Alves',
        id: location.hostname
      },
      user: {
        id: userId,
        name: OWNER_EMAIL,
        displayName: 'Iraneide Alves'
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' },
        { alg: -257, type: 'public-key' }
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred'
      },
      timeout: 60000
    }
  });

  if (!credential || !credential.rawId) return false;

  saveBiometricData({
    credentialId: toBase64Url(credential.rawId),
    refreshToken: session.refresh_token
  });
  return true;
}

export async function signInWithBiometric() {
  const client = getSupabase();
  if (!client) {
    throw new Error('Supabase não configurado.');
  }

  const bio = readBiometricData();
  if (!bio?.credentialId || !bio?.refreshToken) {
    throw new Error('Digital ainda não configurada neste aparelho. Entre com a senha.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: location.hostname,
      allowCredentials: [
        {
          id: fromBase64Url(bio.credentialId),
          type: 'public-key',
          transports: ['internal']
        }
      ],
      userVerification: 'required',
      timeout: 60000
    }
  });

  if (!assertion) {
    throw new Error('Leitura da digital cancelada.');
  }

  const { data, error } = await client.auth.refreshSession({
    refresh_token: bio.refreshToken
  });

  if (error || !data?.session) {
    localStorage.removeItem(BIO_STORAGE_KEY);
    throw new Error('Sessão da digital expirou. Entre com a senha uma vez para reativar.');
  }

  syncBiometricRefreshToken(data.session);
  return data.session;
}
