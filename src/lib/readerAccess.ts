/**
 * Vérification de l'identité du lecteur, sans compte.
 *
 * Le lecteur choisit un code à 6 chiffres la première fois qu'il se déclare
 * dans « Mon espace ». Seule son empreinte SHA-256 part sur le serveur :
 * - `reader_codes/<readerId>`  : empreinte de référence, illisible côté client ;
 * - `reader_unlocks/<readerId>` : preuve que cet appareil a saisi le bon code.
 *
 * Les règles Firestore (firestore.rules) refusent toute réponse d'un lecteur
 * (`assignment_responses`) sans cette preuve : personne ne peut donc confirmer
 * ou annuler une lecture à la place d'un autre lecteur sans connaître son code.
 */
import { doc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { hashReaderCode } from './reader';
import type { Reader } from '../types';

export type ReaderCodeResult = 'claimed' | 'verified' | 'wrong';

const isPermissionDenied = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: string }).code === 'permission-denied';

/** Enregistre (ou met à jour) la preuve que cet appareil connaît le code. */
export const unlockReader = async (readerId: string, codeHash: string): Promise<boolean> => {
  try {
    await setDoc(
      doc(db, 'reader_unlocks', readerId),
      { readerId, codeHash, unlockedAt: new Date().toISOString() },
      { merge: true },
    );
    return true;
  } catch (error) {
    if (isPermissionDenied(error)) return false;
    throw error;
  }
};

/**
 * Première visite : le code saisi devient celui du lecteur.
 * Visites suivantes : le code doit correspondre à celui déjà enregistré.
 */
export const claimOrVerifyReader = async (
  reader: Reader,
  code: string,
): Promise<{ status: ReaderCodeResult; codeHash: string }> => {
  const codeHash = await hashReaderCode(reader.id, code);
  let status: ReaderCodeResult = 'verified';
  try {
    await setDoc(doc(db, 'reader_codes', reader.id), {
      readerId: reader.id,
      parishId: reader.parishId,
      codeHash,
      createdAt: new Date().toISOString(),
    });
    status = 'claimed';
  } catch (error) {
    // Le document existe déjà : on passe à la vérification du code saisi.
    if (!isPermissionDenied(error)) throw error;
  }
  const unlocked = await unlockReader(reader.id, codeHash);
  return { status: unlocked ? status : 'wrong', codeHash };
};
