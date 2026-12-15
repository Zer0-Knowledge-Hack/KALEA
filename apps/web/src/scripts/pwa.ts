/**
 * PWA behaviour: service worker registration (production only), an online/offline notice, a discreet
 * install invitation and an "update available" prompt. Strings come from data attributes set by Base.astro.
 */
const bar = document.getElementById('net-status');
const strings = document.getElementById('pwa-strings')?.dataset ?? {};
const standalone =
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

// Offline / online notice. It never claims data is live while offline.
let onlineTimer: ReturnType<typeof setTimeout> | undefined;
const say = (text: string, action?: { label: string; run: () => void }) => {
  if (!bar) return;
  bar.replaceChildren(document.createTextNode(text));
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.className = 'ml-3 rounded-[6px] bg-apricot px-3 py-1 font-semibold text-ink';
    b.addEventListener('click', action.run);
    bar.append(b);
  }
  bar.hidden = false;
};
const sync = () => {
  clearTimeout(onlineTimer);
  document.documentElement.toggleAttribute('data-offline', !navigator.onLine);
  if (!navigator.onLine) say(strings.offline ?? '');
  else if (bar && !bar.hidden) {
    say(strings.online ?? '');
    onlineTimer = setTimeout(() => (bar.hidden = true), 3000);
  }
};
addEventListener('online', sync);
addEventListener('offline', sync);
if (!navigator.onLine) sync();

// Service worker: only on production builds, over HTTPS or localhost.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const offer = (worker: ServiceWorker) =>
        say(strings.update ?? '', {
          label: strings.reload ?? 'Reload',
          run: () => worker.postMessage('SKIP_WAITING'),
        });
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        next?.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) offer(next);
        });
      });
      // A first install claims the page (controllerchange) without an update: only reload for real updates.
      let reloading = !navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) {
          reloading = false;
          return;
        }
        reloading = true;
        location.reload();
      });
    } catch {
      /* Registration is an enhancement; the site works without it. */
    }
  });
}

// Install invitation: shown only when the browser says the app is installable, never when it is already
// installed, never again after the visitor dismisses it.
const DISMISSED = 'kalea:install-dismissed';
const invite = document.getElementById('pwa-install');
let deferred:
  (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | null = null;
const dismissed = () => {
  try {
    return localStorage.getItem(DISMISSED) === '1';
  } catch {
    return false;
  }
};
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e as typeof deferred;
  if (invite && !standalone && !dismissed()) invite.hidden = false;
});
addEventListener('appinstalled', () => {
  deferred = null;
  if (invite) invite.hidden = true;
});
invite?.querySelector('[data-install]')?.addEventListener('click', async () => {
  if (!deferred) return;
  invite.hidden = true;
  await deferred.prompt();
  await deferred.userChoice;
  deferred = null;
});
invite?.querySelector('[data-dismiss]')?.addEventListener('click', () => {
  invite.hidden = true;
  try {
    localStorage.setItem(DISMISSED, '1');
  } catch {
    /* ignore */
  }
});
