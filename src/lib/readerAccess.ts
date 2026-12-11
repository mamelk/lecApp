/**
 * Identité du lecteur, liée à son appareil — sans compte à créer.
 *
 * Chaque téléphone obtient une identité Firebase anonyme (`uid`). Le lecteur
 * saisit une fois le code d'accès à 6 chiffres que la paroisse lui a remis :
 * l'app enregistre alors `reader_devices/<uid>` = { readerId, codeHash }.
 * Les règles Firestore (firestore.rules) n'acceptent une confirmation ou un
 * désistement que si `reader_devices/<uid>` désigne le lecteur concerné : un
 * autre téléphone ne peut donc pas répondre à sa place, même s'il connaît le
 * code, et un nom non encore remis par la paroisse ne peut pas être pris.
 *
 * Le code lui-même ne quitte jamais l'appareil : `reader_codes/<readerId>`,
 * illisible côté client, ne contient que son empreinte SHA-256.
 */
import { doc, setDoc } from 'firebase/firestore';
import { signInAnonymously } from 'firebase/auth';
import { auth, db } from './firebase';
import { hashReaderCode } from './reader';
import type { Reader } from '../types';

export type DeviceBindingResult = 'bound' | 'wrong-code' | 'device-auth-disabled' | 'error';

/** Identité anonyme de l'appareil (créée au premier usage). */
const ensureDeviceUser = async (): Promise<{ uid: string } | DeviceBindingResult> => {
  if (auth.currentUser) return { uid: auth.currentUser.uid };
  try {
    const credential = await signInAnonymously(auth);
    return { uid: credential.user.uid };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    return code === 'auth/operation-not-allowed' ? 'device-auth-disabled' : 'error';
  }
};

/**
 * Lie cet appareil au lecteur si le code d'accès correspond à celui que la
 * paroisse a émis pour lui.
 */
export const bindDeviceToReader = async (reader: Reader, code: string): Promise<DeviceBindingResult> => {
  const device = await ensureDeviceUser();
  if (typeof device === 'string') return device;

  const codeHash = await hashReaderCode(reader.id, code);
  try {
    await setDoc(
      doc(db, 'reader_devices', device.uid),
      {
        readerId: reader.id,
        parishId: reader.parishId,
        codeHash,
        createdAt: new Date().toISOString(),
      },
      { merge: true },
    );
    return 'bound';
  } catch (error) {
    const errorCode = (error as { code?: string })?.code;
    if (errorCode === 'permission-denied') return 'wrong-code';
    return 'error';
  }
};
