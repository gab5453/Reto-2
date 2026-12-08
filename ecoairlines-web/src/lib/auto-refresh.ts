import { useEffect, useRef } from 'react';

/**
 * Vuelve a consultar cada `everyMs` mientras la pestaña está visible y hay conexión, y apenas la pestaña vuelve a verse. Así el
 * panel muestra las ventas nuevas (web, app o Booking) sin recargar la página. Es una consulta liviana: no corre en segundo
 * plano ni sin conexión, y se detiene al salir de la página.
 */
export function useAutoRefresh(refresh: () => void, everyMs: number, enabled = true) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    if (!enabled) return;
    const visible = () => document.visibilityState === 'visible' && navigator.onLine;
    const id = window.setInterval(() => visible() && latest.current(), everyMs);
    const onVisible = () => visible() && latest.current();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [everyMs, enabled]);
}
