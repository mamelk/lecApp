/**
 * Cloud Functions de notification (FCM Web Push).
 *
 * Deux déclencheurs, un seul envoi de base :
 *  1. `notifyMassCreated` — une messe est créée → tous les appareils abonnés.
 *  2. `notifyPlanningAssigned` — un lecteur vient d'être classé (ou change de
 *     poste) → uniquement son/ses appareil(s), via `push_tokens.readerId`.
 *
 * Les appareils écrivent leur jeton à chaque ouverture de l'app
 * (src/lib/notifications.ts), avec `parishId` (null = global) et `readerId`
 * (null si l'utilisateur n'a pas choisi son nom).
 *
 * Le message porte un bloc `notification` (obligatoire pour que Safari/iOS
 * affiche quelque chose) ET un bloc `data` lu par le service worker
 * (public/sw.js), qui décide du rendu final et du tag (une seule bulle).
 *
 * Déploiement : firebase deploy --only functions (plan Blaze requis).
 */
const { onDocumentCreated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');

admin.initializeApp();

const TOKENS_COLLECTION = 'push_tokens';

const ROLE_LABELS = {
  commentator: 'Commentateur',
  reading1: '1re lecture',
  reading2: '2e lecture',
  universal_prayer: 'Prière universelle',
};

const dateLabelOf = (isoString) => {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/**
 * Envoie un push à une liste de jetons, par lots de 500, et supprime les
 * jetons morts. Retourne le bilan pour les logs.
 */
async function deliver(tokens, { title, body, tag, url = '/', extra = {} }) {
  if (!tokens.length) return { ok: 0, failed: 0, cleaned: 0 };

  // FCM n'accepte que des valeurs texte dans `data`.
  const data = {};
  Object.entries({ title, body, url, ...extra }).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    data[key] = String(value);
  });

  const results = [];
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    const res = await admin.messaging().sendEachForMulticast({
      tokens: batch.map((t) => t.token),
      notification: { title, body },
      data,
      webpush: {
        notification: {
          title,
          body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag,
        },
        fcmOptions: { link: url },
        // Livraison immédiate, conservation 24 h si l'appareil est hors ligne.
        headers: { urgency: 'high', TTL: '86400' },
      },
    });
    results.push({ batch, res });
  }

  const cleanup = [];
  for (const { batch, res } of results) {
    res.responses.forEach((r, idx) => {
      const code = r.error && r.error.code;
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token' ||
        code === 'messaging/invalid-argument'
      ) {
        cleanup.push(admin.firestore().collection(TOKENS_COLLECTION).doc(batch[idx].id).delete());
      }
    });
  }
  if (cleanup.length) await Promise.all(cleanup);

  return {
    ok: results.reduce((n, r) => n + r.res.successCount, 0),
    failed: results.reduce((n, r) => n + r.res.failureCount, 0),
    cleaned: cleanup.length,
  };
}

/** Tous les appareils abonnés, auteur de la messe exclu. */
async function allTokens(createdBy) {
  const snap = await admin.firestore().collection(TOKENS_COLLECTION).get();
  return snap.docs
    .map((d) => ({ id: d.id, token: d.data().token, uid: d.data().uid || null }))
    .filter((t) => Boolean(t.token))
    .filter((t) => !createdBy || t.uid !== createdBy);
}

// ---------------------------------------------------------------------------
// 1. Nouvelle messe → tous les appareils
// ---------------------------------------------------------------------------
exports.notifyMassCreated = onDocumentCreated('masses/{massId}', async (event) => {
  const mass = event.data && event.data.data();
  if (!mass) return null;

  // Une messe déjà passée ne déclenche pas d'alerte « nouvelle messe ».
  const massTime = mass.date ? new Date(mass.date).getTime() : Number.NaN;
  if (!Number.isNaN(massTime) && massTime < Date.now()) {
    console.log('Messe déjà passée, aucun push envoyé :', event.params.massId);
    return null;
  }

  const tokens = await allTokens(mass.createdBy);
  if (!tokens.length) {
    console.log('Aucun appareil abonné : aucun push envoyé.');
    return null;
  }

  const dateLabel = dateLabelOf(mass.date);
  const title = 'Nouvelle messe programmée';
  const body = dateLabel ? `${mass.title} — ${dateLabel}` : String(mass.title || title);

  const summary = await deliver(tokens, {
    title,
    body,
    tag: `mass-${event.params.massId}`,
    extra: { massId: event.params.massId, parishId: mass.parishId || '' },
  });

  console.log(
    `Push messe ${event.params.massId} : ${summary.ok} ok, ${summary.failed} échec, ` +
      `${summary.cleaned} jetons nettoyés.`,
  );
  return null;
});

// ---------------------------------------------------------------------------
// 2. Lecteur classé / remplacé → son téléphone uniquement
// ---------------------------------------------------------------------------
exports.notifyPlanningAssigned = onDocumentWritten(
  'plannings/{planningId}',
  async (event) => {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after || !Array.isArray(after.assignments) || after.assignments.length === 0) return null;

    // Seuls les postes nouvellement attribués (ou changés de lecteur) alertent :
    // une réécriture sans changement ne doit pas re-sonner.
    const before = event.data.before.exists ? event.data.before.data() : null;
    const previous = new Map();
    ((before && before.assignments) || []).forEach((a) => {
      if (a && a.role) previous.set(a.role, a.readerId);
    });
    const fresh = after.assignments.filter(
      (a) => a && a.readerId && previous.get(a.role) !== a.readerId,
    );
    if (!fresh.length) return null;

    const massSnap = await admin.firestore().doc(`masses/${after.massId}`).get();
    if (!massSnap.exists) return null;
    const mass = massSnap.data();
    const massTime = mass.date ? new Date(mass.date).getTime() : Number.NaN;
    if (!Number.isNaN(massTime) && massTime < Date.now()) return null;

    const dateLabel = dateLabelOf(mass.date);
    const readerIds = [...new Set(fresh.map((a) => a.readerId))];

    // Firestore limite `in` à 30 valeurs : on découpe par 10.
    const tokens = [];
    for (let i = 0; i < readerIds.length; i += 10) {
      const chunk = readerIds.slice(i, i + 10);
      const snap = await admin
        .firestore()
        .collection(TOKENS_COLLECTION)
        .where('readerId', 'in', chunk)
        .get();
      snap.forEach((d) => {
        const t = d.data();
        if (t.token && t.readerId) tokens.push({ id: d.id, token: t.token, readerId: t.readerId });
      });
    }

    if (!tokens.length) {
      console.log('Aucun appareil abonné pour les lecteurs classés :', readerIds.join(', '));
      return null;
    }

    let ok = 0;
    let failed = 0;
    let cleaned = 0;
    // Un message par lecteur : le poste et donc le texte diffèrent.
    for (const assignment of fresh) {
      const readerTokens = tokens.filter((t) => t.readerId === assignment.readerId);
      if (!readerTokens.length) continue;
      const roleLabel = ROLE_LABELS[assignment.role] || assignment.role;
      const summary = await deliver(readerTokens, {
        title: 'Votre lecture est fixée',
        body: `${roleLabel} · ${dateLabel} — ${mass.title}`,
        tag: `planning-${after.massId}`,
        extra: {
          massId: after.massId,
          planningId: event.params.planningId,
          readerId: assignment.readerId,
          role: assignment.role,
          parishId: after.parishId || mass.parishId || '',
        },
      });
      ok += summary.ok;
      failed += summary.failed;
      cleaned += summary.cleaned;
    }

    console.log(
      `Push classement ${event.params.planningId} : ${ok} ok, ${failed} échec, ` +
        `${cleaned} jetons nettoyés.`,
    );
    return null;
  },
);
