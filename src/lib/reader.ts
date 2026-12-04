/**
 * Identité du lecteur sur cet appareil — sans compte.
 *
 * Le lecteur choisit son nom une seule fois dans « Mon espace » (page
 * publique de la paroisse) ; l'app s'en souvient pour lui montrer ses
 * lectures et pour que son téléphone reçoive les alertes personnelles
 * (voir src/lib/notifications.ts et functions/index.js).
 */
const READER_KEY = 'lecapp_reader_id';
const READER_NAME_KEY = 'lecapp_reader_name';
const LAST_PARISH_KEY = 'lecapp_last_parish';
const READER_CODE_KEY = 'lecapp_reader_code_hash';

const readKey = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeKey = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Mode privé / stockage bloqué : l'identité ne survivra pas au rechargement.
  }
};

export const getStoredReaderId = (): string | null => readKey(READER_KEY);
export const getStoredReaderName = (): string | null => readKey(READER_NAME_KEY);

export const storeReader = (id: string, name: string): void => {
  writeKey(READER_KEY, id);
  writeKey(READER_NAME_KEY, name);
};

export const clearStoredReader = (): void => {
  writeKey(READER_KEY, null);
  writeKey(READER_NAME_KEY, null);
  writeKey(READER_CODE_KEY, null);
};

/**
 * Code personnel du lecteur (6 chiffres) : seule son empreinte est conservée
 * sur l'appareil, pour rejouer la preuve auprès des règles Firestore sans
 * redemander le code à chaque action (voir src/lib/readerAccess.ts).
 */
export const getStoredReaderCodeHash = (): string | null => readKey(READER_CODE_KEY);

export const storeReaderCodeHash = (hash: string): void => writeKey(READER_CODE_KEY, hash);

export const normalizeReaderCode = (raw: string): string => raw.replace(/\D/g, '').slice(0, 6);

/** Empreinte SHA-256 de `<readerId>:<code>` — le code ne quitte jamais l'appareil. */
export const hashReaderCode = async (readerId: string, code: string): Promise<string> => {
  const bytes = new TextEncoder().encode(`${readerId}:${normalizeReaderCode(code)}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

/** Dernière paroisse consultée : permet de rouvrir l'app directement dessus. */
export const getLastParishId = (): string | null => readKey(LAST_PARISH_KEY);
export const rememberLastParish = (parishId: string | null): void =>
  writeKey(LAST_PARISH_KEY, parishId);
