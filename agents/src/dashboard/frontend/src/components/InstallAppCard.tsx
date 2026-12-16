/**
 * InstallAppCard — one place that tells a learner how to get LingLang onto
 * their home screen, without a native app in an app store.
 *
 * Three audiences:
 *  - iPhone/iPad (any browser, all WebKit): no install event exists. Show the
 *    Share-sheet instruction, because that is the only route and users do not
 *    discover it on their own.
 *  - Chrome/Edge/Android: `beforeinstallprompt` is deferred and turned into a
 *    real Install button, so the prompt happens on our tap, not mid-lesson.
 *  - Anything else: the browser-menu route, since the card is the in-product
 *    answer to "do you have an app?" and must not vanish when the event is
 *    late or unsupported.
 *
 * Already installed (standalone display-mode) renders nothing, as does a
 * dismissed card: this is a nudge, not a nag. Dismissal lives in localStorage.
 */
import { Button } from '@heroui/react';
import { Share, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import './install-app.css';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'linglang-install-dismissed';

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const displayMode = window.matchMedia?.('(display-mode: standalone)')?.matches ?? false;
  const iosStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return displayMode || iosStandalone;
}

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ reports as a Mac; the touch-point count is the discriminator.
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

export function InstallAppCard() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [installed, setInstalled] = useState(isStandalone);
  const [busy, setBusy] = useState(false);
  const ios = isIOS();

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* private mode: the nudge just comes back next visit */
    }
  };

  const install = async () => {
    if (!deferred) return;
    setBusy(true);
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === 'accepted') setInstalled(true);
      else dismiss();
    } finally {
      setBusy(false);
      setDeferred(null);
    }
  };

  return (
    <section className="install-app-card" aria-label="Add LingLang to your home screen">
      <span className="install-app-icon" aria-hidden="true">
        <Smartphone size={20} />
      </span>
      <div className="install-app-copy">
        <strong>Add LingLang to your home screen</strong>
        {ios ? (
          <span>
            Open the Share menu{' '}
            <Share className="install-app-inline-icon" size={14} aria-label="Share" />, then{' '}
            <em>Add to Home Screen</em>. No App Store needed.
          </span>
        ) : deferred ? (
          <span>Opens full screen with its own icon. No app store needed.</span>
        ) : (
          <span>
            Open your browser menu and choose <em>Install app</em> or <em>Add to Home Screen</em>.
          </span>
        )}
        <span className="install-app-actions">
          {!ios && deferred && (
            <Button size="sm" variant="primary" isPending={busy} onPress={install}>
              Install app
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={dismiss}>
            Not now
          </Button>
        </span>
      </div>
    </section>
  );
}
