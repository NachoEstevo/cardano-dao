import { initDemo } from './demo.js';

const hosted = import.meta.env.MODE === 'hosted';
if (hosted || (import.meta.env.DEV && Number.isInteger(import.meta.env.KADO_APP_PORT))) {
  const app = hosted ? '/app' : `http://localhost:${import.meta.env.KADO_APP_PORT}/`;
  const personal = !hosted && import.meta.env.CARDO_PREVIEW;
  for (const link of document.querySelectorAll('[data-open-app]')) {
    link.href = app + (personal ? '' : '#personal');
    link.textContent = personal ? 'Preview costs' : 'Open Cardo';
  }
  if (!personal) {
    document.querySelector('[data-business]').href = app + '#business';
    const dashboard = document.querySelector('[data-dashboard]');
    dashboard.href = app + '#business';
    dashboard.textContent = 'Explore the dashboard';
  }
}

if (hosted) {
  const subscriptions = document.querySelector('a[href="#demo"]');
  const costs = document.createElement('a');
  costs.href = '/preview/';
  costs.textContent = 'Preview costs';
  subscriptions.before(costs);
  subscriptions.textContent = 'Subscription demo';
  document.querySelector('.foot-links').prepend(subscriptions);
}

const demo = document.querySelector('#demo');
initDemo(demo);
document.documentElement.classList.remove('no-js');
document.querySelectorAll('a[href="#demo"]').forEach((link) => {
  link.setAttribute('aria-haspopup', 'dialog');
  link.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    demo.showModal();
  });
});
demo.querySelector('.demo-close').addEventListener('click', (event) => {
  event.preventDefault();
  demo.close();
});

// Preserve existing links to the standalone demo.
function syncDemo() {
  if (location.hash === '#demo') demo.showModal();
  else if (demo.open) demo.close();
}
demo.addEventListener('close', () => {
  if (location.hash === '#demo') history.replaceState(history.state, '', location.pathname + location.search);
});
window.addEventListener('hashchange', syncDemo);
syncDemo();
