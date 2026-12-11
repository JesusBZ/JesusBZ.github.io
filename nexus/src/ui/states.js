import { t } from '../core/i18n.js';

export function setViewBusy(viewId, busy) {
  if (typeof document === 'undefined') return;
  const view = document.querySelector(`.nx-view[data-view="${viewId}"]`);
  if (view) {
    view.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
}

export function showEmptyState(onReset = null) {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('emptyState');
  if (!box) return;
  box.classList.add('show');
  const btn = box.querySelector('#btnEmptyReset');
  if (btn) {
    btn.onclick = () => {
      if (typeof onReset === 'function') onReset();
    };
  }
}

export function hideEmptyState() {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('emptyState');
  if (box) box.classList.remove('show');
}

export function showViewError(viewId, err, onRetry = null) {
  if (typeof document === 'undefined') return;
  const banner = document.querySelector(`.nx-error[data-error-for="${viewId}"]`) || document.querySelector('.nx-error');
  if (!banner) return;
  banner.setAttribute('role', 'alert');
  const msgEl = banner.querySelector('[data-error-msg]') || banner;
  const errText = err?.message || (typeof err === 'string' && err) || t('err.unknown', 'Error inesperado de cálculo.');
  msgEl.textContent = `${t('err.prefix', 'Error de cálculo:')} ${errText}`;
  const btn = banner.querySelector('[data-retry]');
  if (btn) {
    btn.onclick = async () => {
      clearViewError(viewId);
      if (typeof onRetry === 'function') await onRetry();
    };
  }
  banner.classList.add('show');
}

export function clearViewError(viewId) {
  if (typeof document === 'undefined') return;
  const banner = document.querySelector(`.nx-error[data-error-for="${viewId}"]`);
  if (banner) banner.classList.remove('show');
}

export function installRejectionGuard(onErr) {
  if (typeof window === 'undefined') return () => {};
  const handler = (ev) => {
    ev.preventDefault?.();
    if (typeof onErr === 'function') onErr(ev.reason);
  };
  window.addEventListener('unhandledrejection', handler);
  return () => window.removeEventListener('unhandledrejection', handler);
}
