const GA_ID = 'G-9M6MYPFL3M';
const LINKER_DOMAINS = ['jesusbzerpa.github.io', 'jesusbezerpa.github.io', 'jesusbz.github.io'];

export function initDeferredAnalytics() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let loaded = false;

  const loadGa4 = () => {
    if (loaded) return;
    loaded = true;
    for (const ev of events) {
      window.removeEventListener(ev, loadGa4);
    }
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('config', GA_ID, {
      linker: { domains: LINKER_DOMAINS }
    });

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
    document.head.appendChild(script);
  };

  const events = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
  for (const ev of events) {
    window.addEventListener(ev, loadGa4, { once: true, passive: true });
  }

  return loadGa4;
}
