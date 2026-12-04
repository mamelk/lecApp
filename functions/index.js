/**
 * Cloud Function : envoie une notification push à TOUS les appareils abonnés
 * dès qu'une messe est créée dans Firestore (collection `masses`), que
 * l'application soit ouverte, en arrière-plan ou complètement fermée.
 *
 * - `push_tokens/{token}` est écrit par l'app à chaque ouverture (voir
 *   src/lib/notifications.ts). `parishId` peut être null : l'abonnement est
 *   alors global (page d'accueil publique).
 * - Le message porte à la fois un bloc `notification` (obligatoire pour que
 *   Safari/iOS affiche quelque chose) et un bloc `data` lu par le service
 *   worker de l'app (public/sw.js), qui décide du rendu final.
 *
 * Déploiement : firebase deploy --only functions:notifyMassCreated
 * (plan Blaze requis pour les Cloud Functions).
 */
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');

admin.initializeApp();

const TOKENS_COLLECTION = 'push_tokens';
const TITLE = 'Nouvelle messe programmée';

exports.notifyMassCreated = onDocumentCreated('masses/{massId}', async (event) => {
  const mass = event.data && event.data.data();
  if (!mass) return null;

  // Une messe déjà passée ne déclenche pas d'alerte « nouvelle messe ».
  const massTime = mass.date ? new Date(mass.date).getTime() : Number.NaN;
  if (!Number.isNaN(massTime) && massTime < Date.now()) {
    console.log('Messe déjà passée, aucun push envoyé :', event.params.massId);
    return null;
  }

  const tokensSnap = await admin.firestore().collection(TOKENS_COLLECTION).get();
  if (tokensSnap.empty) {
    console.log('Aucun appareil abonné : aucun push envoyé.');
    return null;
  }

  const when = mass.date ? new Date(mass.date) : null;
  const dateLabel = when
    ? when.toLocaleDateString('fr-FR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
  const body = dateLabel ? `${mass.title} — ${dateLabel}` : String(mass.title || TITLE);

  const data = {
    title: TITLE,
    body,
    massId: event.params.massId,
    parishId: mass.parishId || '',
    url: '/',
  };

  const tokens = tokensSnap.docs
    .map((d) => ({ id: d.id, token: d.data().token, uid: d.data().uid || null }))
    .filter((t) => Boolean(t.token))
    // L'auteur de la messe a déjà l'app ouverte : pas de push pour son appareil.
    .filter((t) => !mass.createdBy || t.uid !== mass.createdBy);

  if (!tokens.length) {
    console.log('Aucun appareil à notifier (auteur exclu).');
    return null;
  }

  // Envoi par lots de 500 (limite FCM). `sendEachForMulticast` renvoie une
  // réponse par jeton : les jetons morts sont supprimés juste après.
  const results = [];
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    const res = await admin.messaging().sendEachForMulticast({
      tokens: batch.map((t) => t.token),
      // Bloc notification : indispensable pour iOS/Safari et pour les
      // navigateurs qui n'exécutent pas encore le service worker de l'app.
      notification: { title: TITLE, body },
      data,
      webpush: {
        notification: {
          title: TITLE,
          body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag: `mass-${event.params.massId}`,
        },
        fcmOptions: { link: '/' },
        // Livraison immédiate et conservation 24 h si l'appareil est hors ligne.
        headers: { urgency: 'high', TTL: '86400' },
      },
    });
    results.push({ batch, res });
  }

  // Supprimer les jetons expirés / non enregistrés.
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

  console.log(
    `Push messe ${event.params.massId} : ${results.reduce((n, r) => n + r.res.successCount, 0)} ok, ` +
      `${results.reduce((n, r) => n + r.res.failureCount, 0)} échec, ` +
      `${cleanup.length} jetons nettoyés.`,
  );
  return null;
});
