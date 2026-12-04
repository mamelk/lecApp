import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui';
import {
  enableMassAlerts,
  ensurePushSubscription,
  notificationsSupported,
  permissionState,
  pushConfigured,
  unsubscribeFromMassNotifications,
} from '../lib/notifications';

/**
 * Bouton « Notifications » :
 * - demande la permission système puis abonne l'appareil aux alertes de
 *   nouvelle messe (push FCM si configuré, notification locale sinon) ;
 * - propose le retrait d'abonnement tant que la permission est accordée ;
 * - masqué si le navigateur ne supporte pas les notifications.
 *
 * L'abonnement est global quand aucune paroisse n'est sélectionnée (page
 * d'accueil) : l'appareil reçoit alors les alertes de toute nouvelle messe.
 */
export const NotificationsBell: React.FC<{ parishId: string | null }> = ({ parishId }) => {
  const [permission, setPermission] = useState(permissionState());
  const [busy, setBusy] = useState(false);
  const parishIdRef = useRef(parishId);
  parishIdRef.current = parishId;

  useEffect(() => {
    setPermission(permissionState());
  }, []);

  const enable = useCallback(async () => {
    setBusy(true);
    try {
      const mode = await enableMassAlerts(parishIdRef.current);
      if (mode === 'denied') {
        setPermission('denied');
        toast.error(
          'Notifications refusées. Autorisez-les dans les paramètres du navigateur pour être alerté des nouvelles messes.',
        );
        return;
      }
      setPermission('granted');
      toast.success(
        mode === 'push'
          ? 'Alertes activées : notification à chaque nouvelle messe, même application fermée.'
          : 'Alertes activées pour cet appareil (application ouverte).',
        { duration: 8000 },
      );
    } catch (e) {
      console.error('Activation des notifications impossible', e);
      toast.error('Impossible d’activer les notifications sur cet appareil.');
    } finally {
      setBusy(false);
    }
  }, []);

  // Permission déjà accordée mais jeton push absent (première visite après
  // acceptation, ancienne version de l'app, jeton renouvelé…) : on ré-abonne
  // silencieusement, sinon cet appareil ne reçoit jamais de push app fermée.
  useEffect(() => {
    if (permission !== 'granted') return;
    void ensurePushSubscription(parishId);
  }, [parishId, permission]);

  /**
   * Juste après l'installation (ou au premier lancement de l'app installée),
   * on propose d'activer les alertes : c'est le seul moment où le téléphone,
   * encore muet, peut devenir un destinataire du push.
   */
  useEffect(() => {
    if (permission !== 'default') return;
    if (!notificationsSupported()) return;

    const ask = (reason: string) => {
      const key = 'lecapp_alert_prompt_at';
      try {
        const last = Number(sessionStorage.getItem(key) || 0);
        if (Date.now() - last < 12 * 60 * 60 * 1000) return;
        sessionStorage.setItem(key, String(Date.now()));
      } catch {
        // sessionStorage indisponible : on demande quand même, une fois par montage.
      }
      toast(reason, {
        duration: 20000,
        action: { label: 'Activer', onClick: () => void enable() },
      });
    };

    const onInstalled = () =>
      ask('Application installée : activez les alertes pour être prévenu à chaque nouvelle messe, même fermée.');

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) {
      ask('Activez les alertes : une notification à chaque nouvelle messe, même application fermée.');
    }

    window.addEventListener('appinstalled', onInstalled);
    return () => window.removeEventListener('appinstalled', onInstalled);
  }, [permission, enable]);

  if (permission === 'unsupported') return null;

  const disable = async () => {
    setBusy(true);
    try {
      await unsubscribeFromMassNotifications();
      toast.info('Notifications désactivées sur cet appareil.');
    } finally {
      setBusy(false);
    }
  };

  if (permission === 'granted') {
    return (
      <span
        className="hidden items-center gap-1.5 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-accent md:flex"
        title={
          pushConfigured()
            ? 'Alertes de nouvelle messe activées (push, même app fermée)'
            : 'Alertes de nouvelle messe activées (app ouverte)'
        }
      >
        <BellRing size={14} />
        <button
          onClick={disable}
          disabled={busy}
          className="underline decoration-dotted underline-offset-2 hover:text-white"
          title="Désactiver les notifications"
        >
          Alertes messe
        </button>
      </span>
    );
  }

  return (
    <Button
      variant={permission === 'denied' ? 'secondary' : 'accent'}
      className="text-xs"
      onClick={enable}
      disabled={busy}
      title="Recevoir une notification à chaque nouvelle messe"
      aria-label={
        permission === 'denied' ? 'Notifications bloquées' : 'Activer les alertes de nouvelle messe'
      }
    >
      {permission === 'denied' ? <BellOff size={15} /> : <Bell size={15} />}
      <span className="hidden lg:inline">
        {permission === 'denied' ? 'Notifications bloquées' : 'Activer les alertes'}
      </span>
    </Button>
  );
};
