// Tells an open screen (or the installed app) that a newer version is live, so a counter that
// stays open all day never keeps running old code without knowing.
import { useEffect, useState } from 'react';

const currentScript = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? null;

async function liveScript(): Promise<string | null> {
  try {
    const res = await fetch('/', { cache: 'no-store', headers: { accept: 'text/html' } });
    if (!res.ok) return null;
    const m = (await res.text()).match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/);
    return m ? m[1]! : null;
  } catch {
    return null; // offline: nothing to compare
  }
}

export function useNewVersion(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const mine = currentScript();
    if (!mine || !import.meta.env.PROD) return;
    let stop = false;
    const check = async () => {
      const live = await liveScript();
      if (!stop && live && live !== mine) setReady(true);
    };
    const onFocus = () => document.visibilityState === 'visible' && void check();
    void check();
    const t = setInterval(() => void check(), 5 * 60_000);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
  return ready;
}

/** Fresh page with the new version. The cart and held bills are saved on the device, so nothing is lost. */
export async function reloadToNewVersion() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
  } catch {
    /* reload anyway */
  }
  window.location.reload();
}
