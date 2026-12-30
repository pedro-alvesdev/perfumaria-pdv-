import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, DB_SCHEMA, isSupabaseConfigured } from './config.js';

const REMEMBER_KEY = 'perfumaria_keep_connected';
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
  return data.session;
}

export async function signInWithEmail(email, password, keepConnected = true) {
  const client = getSupabase();
  if (!client) {
    throw new Error('Supabase não configurado em js/config.js.');
  }

  localStorage.setItem(REMEMBER_KEY, keepConnected ? 'true' : 'false');

  const { data, error } = await client.auth.signInWithPassword({
    email: String(email || '').trim(),
    password: String(password || '')
  });
  if (error) throw error;
  return data.session;
}

export async function signOut() {
  const client = getSupabase();
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (error) throw error;
}

export function onAuthChange(callback) {
  const client = getSupabase();
  if (!client) return { data: { subscription: { unsubscribe() {} } } };
  return client.auth.onAuthStateChange((_event, session) => {
    callback(session);
  });
}
