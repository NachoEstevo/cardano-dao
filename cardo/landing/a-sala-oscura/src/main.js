import { initDemo } from './demo.js';
import { initTour } from './tour.js';

const hosted = import.meta.env.MODE === 'hosted';
const origin = import.meta.env.VITE_CARDO_ORIGIN;
const local = import.meta.env.DEV && Number.isInteger(import.meta.env.KADO_APP_PORT);
const previewOnly = local && import.meta.env.CARDO_PREVIEW;
const app = local ? `http://localhost:${import.meta.env.KADO_APP_PORT}/` :
  hosted ? '/app' : origin ? origin + '/app' : '';
const interactive = app && !previewOnly;
for (const link of document.querySelectorAll('[data-open-app]')) {
  link.href = interactive ? app + '#personal' : previewOnly ? app : '#screens/personal-cards';
  link.textContent = interactive ? 'Open Cardo' : previewOnly ? 'Preview costs' : 'View screens';
}
for (const link of document.querySelectorAll('[data-team-entry],[data-business],[data-dashboard]')) {
  link.href = interactive ? app + '#business' : '#screens/business-overview';
  if (link.hasAttribute('data-dashboard')) link.textContent = interactive ? 'Explore the dashboard' : 'View business screens';
}

const subscriptions = document.querySelector('a[href="#demo"]');
const personal = document.createElement('a');
subscriptions.before(personal);
if (interactive) {
  personal.href = local ? new URL('/preview/', app).href : hosted ? '/preview/' : origin + '/preview/';
  personal.textContent = 'Preview costs';
} else {
  personal.href = '#screens/personal-cards';
  personal.textContent = 'View personal screens';
  initTour();
}
subscriptions.textContent = 'Subscription demo';
document.querySelector('.foot-links').prepend(subscriptions);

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
