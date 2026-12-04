import type { QuerySnapshot, DocumentData } from 'firebase/firestore';
import { doc, deleteDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { format, parseISO } from 'date-fns';
import { fr } from 'date-fns/locale';
import { db, auth } from './firebase';
import { getStoredReaderId } from './reader';
import type { Mass } from '../types';

/**
 * Deux couches de notifications pour la création d'une messe :
 *  1. Locale  — l'app ouverte (ou en arrière-plan) reçoit le snapshot Firestore
 *     et affiche une notification système via le service worker. Aucune
 *     configuration requise.
 *  2. Push FCM — abonnement enregistré dans `push_tokens` ; la Cloud Function
 *     functions/index.js envoie le push même quand l'app est fermée.
 *
 * La clé VAPID publique est fournie par défaut (ce n'est pas un secret) pour
 * que le push fonctionne aussi quand la variable d'environnement n'est pas
 * injectée au build. Elle doit être celle du projet Firebase (Console →
 * Cloud Messaging → Certificats push web).
 */
const DEFAULT_VAPID_KEY =
  'BH-4CJYJDoY1oqL_HWqWpMVW2bamizieCE_5PRf8hYWtiivU3XF7q1Nxynj9cmVsfDvlNIXc_f40TOC0slSITc0';

const VAPID_KEY =
  (import.meta.env.VITE_FIREBASE_MESSAGING_VAPID_KEY as string | undefined) || DEFAULT_VAPID_KEY;
const TOKEN_STORAGE_KEY = 'lecapp_push_token';
const OPTOUT_STORAGE_KEY = 'lecapp_push_optout';
const TOKEN_COLLECTION = 'push_tokens';

/** Ids déjà notifiés cette session (évite les doublons entre listeners). */
const notifiedIds = new Set<string>();
/** Messe que cet appareil vient de créer : pas de notification pour soi. */
const locallyCreatedIds = new Set<string>();
/**
 * Requêtes déjà hydratées. Le premier snapshot d'un listener contient TOUT
 * l'historique : sans ce garde-fou, ouvrir l'app rejoue une notification pour
 * chaque messe déjà programmée (y compris les messes passées).
 */
const hydratedQueries = new WeakSet<object>();

export const notificationsSupported = (): boolean =>
  typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;

export const permissionState = (): NotificationPermission | 'unsupported' =>
  notificationsSupported() ? Notification.permission : 'unsupported';

export const pushConfigured = (): boolean => Boolean(VAPID_KEY);

/** À appeler juste après addDoc(masses) sur l'appareil créateur. */
export const markMassCreatedLocally = (massId: string): void => {
  locallyCreatedIds.add(massId);
  notifiedIds.add(massId);
};

export const requestNotificationPermission = async (): Promise<NotificationPermission> => {
  if (!notificationsSupported()) return 'denied';
  if (Notification.permission === 'granted') return 'granted';
  return Notification.requestPermission();
};

/**
 * Son d'alerte — l'API Notifications n'a pas d'option `sound` et certains
 * navigateurs n'émettent rien quand l'app est au premier plan. Un court bip
 * synthétisé (aucun fichier à charger) garantit qu'on entend une messe
 * arriver ; hors app ouverte, c'est le canal système du téléphone qui sonne
 * (voir public/sw.js et functions/index.js).
 */
let alertAudio: AudioContext | null = null;

const getAlertAudio = (): AudioContext | null => {
  if (typeof window === 'undefined') return null;
  try {
    if (!alertAudio) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      alertAudio = new Ctor();
    }
    return alertAudio;
  } catch {
    return null;
  }
};

export const playAlertSound = (): void => {
  const ctx = getAlertAudio();
  if (!ctx) return;
  const play = () => {
    const now = ctx.currentTime;
    // Deux notes brèves, type carillon.
    [880, 660].forEach((frequency, index) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const start = now + index * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.28, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.18);
    });
  };
  if (ctx.state === 'suspended') {
    void ctx.resume().then(play).catch(() => {});
  } else {
    play();
  }
};

// Les navigateurs bloquent l'audio avant une interaction : on débloque le
// contexte au premier geste pour que le bip puisse sonner ensuite.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const unlockAudio = () => {
    const ctx = getAlertAudio();
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => {});
    window.removeEventListener('pointerdown', unlockAudio);
    window.removeEventListener('keydown', unlockAudio);
    window.removeEventListener('touchstart', unlockAudio);
  };
  window.addEventListener('pointerdown', unlockAudio);
  window.addEventListener('keydown', unlockAudio);
  window.addEventListener('touchstart', unlockAudio);
}

/** Affiche une notification via le SW (requis sur Android), sinon via l'API page. */
const showNotification = async (
  title: string,
  // `vibrate` fait partie de la spec Notifications mais pas du type DOM.
  options: NotificationOptions & { data?: unknown; vibrate?: number | number[] },
): Promise<void> => {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  // L'alerte système n'a pas d'option son : on accompagne le visuel d'un bip.
  playAlertSound();
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
  } catch (e) {
    console.warn('showNotification via SW indisponible, tentative directe', e);
  }
  try {
    new Notification(title, options);
  } catch (e) {
    // Android Chrome n'autorise pas Notification() depuis la page : silencieux.
    console.warn('Notification directe impossible', e);
  }
};

/** Date ISO de la messe, null si illisible. */
const massTime = (mass: Mass): number | null => {
  const time = parseISO(mass.date).getTime();
  return Number.isNaN(time) ? null : time;
};

/**
 * Affiche les nouvelles messes d'un snapshot Firestore (docChanges 'added').
 * - le premier snapshot (hydratation) est ignoré : il contient l'historique ;
 * - seules les messes à venir déclenchent une alerte.
 */
export const notifyNewMassesFromSnapshot = (snapshot: QuerySnapshot<DocumentData>): void => {
  const query = snapshot.query as unknown as object;
  if (!hydratedQueries.has(query)) {
    hydratedQueries.add(query);
    // Mémorise l'historique pour ne jamais le rejouer dans cette session.
    snapshot.docs.forEach((d) => notifiedIds.add(d.id));
    return;
  }
  if (!notificationsSupported() || Notification.permission !== 'granted') return;

  snapshot.docChanges().forEach((change) => {
    if (change.type !== 'added') return;
    const id = change.doc.id;
    if (notifiedIds.has(id) || locallyCreatedIds.has(id)) return;
    notifiedIds.add(id);
    const mass = { ...(change.doc.data() as Mass), id };

    const time = massTime(mass);
    // Une messe déjà passée ne mérite pas une alerte « nouvelle messe ».
    if (time !== null && time < Date.now()) return;

    const when = (() => {
      try {
        return format(parseISO(mass.date), "d MMMM yyyy 'à' HH:mm", { locale: fr });
      } catch {
        return mass.date;
      }
    })();
    void showNotification('Nouvelle messe programmée', {
      body: `${mass.title} — ${when}`,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: `mass-${id}`,
      // Même tag que le push FCM (public/sw.js) : une seule bulle, mais
      // canal non silencieux pour que le téléphone sonne.
      silent: false,
      vibrate: [200, 100, 200],
      data: { url: '/' },
    });
  });
};

/**
 * Enregistre l'abonnement push de cet appareil (permission déjà accordée).
 *
 * `parishId` vaut null pour un abonnement global (visiteur de la page
 * d'accueil) : la Cloud Function notifie alors cet appareil quelle que soit
 * la paroisse de la messe créée.
 */
const registerPushToken = async (parishId: string | null): Promise<'push' | 'local'> => {
  if (!VAPID_KEY || !('PushManager' in window)) return 'local';
  const registration =
    (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.ready);
  if (!registration) return 'local';

  const { getMessaging, getToken } = await import('firebase/messaging');
  const { app } = await import('./firebase');
  const messaging = getMessaging(app);
  const token = await getToken(messaging, {
    vapidKey: VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  if (!token) return 'local';

  await setDoc(
    doc(db, TOKEN_COLLECTION, token),
    {
      token,
      // null = alertes pour toutes les paroisses (page d'accueil publique).
      parishId: parishId ?? null,
      // Identité lecteur choisie sur cet appareil : c'est elle qui permet à la
      // Cloud Function de prévenir UNIQUEMENT le lecteur classé (alertes
      // personnelles « votre lecture est fixée »).
      readerId: getStoredReaderId(),
      uid: auth.currentUser?.uid ?? null,
      platform: /android/i.test(navigator.userAgent)
        ? 'android'
        : /iphone|ipad/i.test(navigator.userAgent)
          ? 'ios'
          : 'web',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
  localStorage.removeItem(OPTOUT_STORAGE_KEY);
  return 'push';
};

/** Abonnement déjà enregistré pendant cette session (clé paroisse+lecteur). */
let ensuredKey: string | null = null;

/**
 * Ré-abonne silencieusement cet appareil si la permission est déjà accordée
 * mais qu'aucun jeton n'est enregistré (première visite après acceptation,
 * échec réseau précédent, ancienne version de l'app…). Sans cela, un appareil
 * n'était jamais abonné au push tant que l'utilisateur ne recliquait pas.
 */
export const ensurePushSubscription = async (
  parishId: string | null,
  options: { force?: boolean } = {},
): Promise<void> => {
  const readerId = getStoredReaderId();
  const key = `${parishId ?? '-'}|${readerId ?? '-'}`;
  // Le lecteur vient de choisir son nom : `force` réécrit le jeton pour que
  // les alertes personnelles arrivent sur cet appareil.
  if (!options.force && ensuredKey === key) return;
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  if (!VAPID_KEY || !('PushManager' in window)) return;
  if (localStorage.getItem(OPTOUT_STORAGE_KEY)) return;
  try {
    // Toujours ré-enregistrer (et non seulement la première visite) : FCM
    // renouvelle les jetons, et un jeton supprimé côté serveur (nettoyage des
    // jetons expirés) ne doit pas couper définitivement les alertes.
    const mode = await registerPushToken(parishId);
    if (mode === 'push') ensuredKey = key;
  } catch (e) {
    console.warn('Ré-abonnement push silencieux impossible', e);
  }
};

/** Abonne cet appareil aux pushes de nouvelle messe (si configuré). Retourne le mode actif. */
export const subscribeToMassNotifications = async (
  parishId: string | null,
): Promise<'push' | 'local'> => {
  const permission = await requestNotificationPermission();
  if (permission !== 'granted') return 'local';
  if (!VAPID_KEY || !('PushManager' in window)) return 'local';

  try {
    const mode = await registerPushToken(parishId);
    if (mode === 'push') ensuredKey = `${parishId ?? '-'}|${getStoredReaderId() ?? '-'}`;
    return mode;
  } catch (e) {
    console.error('Abonnement FCM impossible', e);
    return 'local';
  }
};

/**
 * Demande la permission puis abonne l'appareil — à appeler depuis un clic
 * (les navigateurs refusent une demande de permission sans geste utilisateur).
 */
export const enableMassAlerts = async (
  parishId: string | null,
): Promise<'push' | 'local' | 'denied'> => {
  const permission = await requestNotificationPermission();
  if (permission !== 'granted') return 'denied';
  return subscribeToMassNotifications(parishId);
};

/** Retire l'abonnement de cet appareil (push) et mémorise le retrait. */
export const unsubscribeFromMassNotifications = async (): Promise<void> => {
  // Mémorisé même sans jeton : évite le ré-abonnement automatique au démarrage.
  localStorage.setItem(OPTOUT_STORAGE_KEY, '1');
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) return;
  try {
    await deleteDoc(doc(db, TOKEN_COLLECTION, token));
  } catch (e) {
    console.warn('Suppression du jeton push impossible', e);
  }
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  } catch (e) {
    console.warn('Désabonnement push impossible', e);
  }
};
