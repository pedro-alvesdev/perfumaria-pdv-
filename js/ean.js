import { EAN_LOOKUP_TIMEOUT_MS } from './config.js';

const EAN_CACHE_KEY = 'perfumaria_ean_cache_v1';

export function normalizeEan(raw) {
  return String(raw || '').replace(/\D/g, '').trim();
}

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(EAN_CACHE_KEY) || '{}');
  } catch (_err) {
    return {};
  }
}

function writeCache(ean, data) {
  try {
    const cache = readCache();
    cache[ean] = { ...data, cachedAt: Date.now() };
    localStorage.setItem(EAN_CACHE_KEY, JSON.stringify(cache));
  } catch (_err) {
    // Ignora se localStorage estiver cheio
  }
}

function parseVolumeMl(quantityText) {
  const match = String(quantityText || '').match(/(\d+(?:[.,]\d+)?)\s*ml/i);
  if (!match) return null;
  const num = Math.round(Number(match[1].replace(',', '.')));
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Consulta automática assíncrona de EAN em base aberta (Open Beauty Facts)
 * com timeout curto (~3s) e cache em localStorage.
 * Nunca lança erro nem trava o fluxo manual.
 */
export async function lookupEanOnline(rawEan) {
  const ean = normalizeEan(rawEan);
  if (ean.length < 8 || ean.length > 14) {
    return { found: false, reason: 'invalid_ean' };
  }

  const cache = readCache();
  if (cache[ean]) {
    return { ...cache[ean], fromCache: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EAN_LOOKUP_TIMEOUT_MS);

  try {
    const url = `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=product_name,brands,quantity`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });

    if (res.ok) {
      const json = await res.json();
      if (json && json.status === 1 && json.product) {
        const nome = (json.product.product_name || '').trim();
        const marca = (json.product.brands || '').split(',')[0].trim();
        const volume_ml = parseVolumeMl(json.product.quantity);

        if (nome || marca) {
          const result = {
            found: true,
            source: 'openbeautyfacts',
            nome,
            marca,
            volume_ml
          };
          writeCache(ean, result);
          return result;
        }
      }
    }

    return { found: false, reason: 'not_found' };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { found: false, reason: 'timeout' };
    }
    return { found: false, reason: 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}
