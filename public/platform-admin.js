const setupForm = document.getElementById('platform-admin-setup-form');
const loginForm = document.getElementById('platform-admin-login-form');
const hint = document.getElementById('platform-admin-hint');
const feedback = document.getElementById('platform-admin-feedback');
const PLATFORM_API = '/api/v1/platform-admin/auth';

function showError(message) {
  feedback.textContent = message;
  feedback.className = 'toast toast-err';
}

async function api(path, options = {}) {
  const res = await fetch(`${PLATFORM_API}${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...(options.headers || {}) },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

async function bootstrap() {
  try {
    const status = await api('/setup-status');
    if (status.setupRequired) {
      hint.textContent = status.setupTokenRequired
        ? 'Complete first-run Catalog Administrator setup using the one-time token from the server data folder.'
        : 'Development mode: create the initial Catalog Administrator account.';
      setupForm.classList.remove('hidden');
      return;
    }
    hint.textContent = 'Sign in with your Catalog Administrator credentials.';
    loginForm.classList.remove('hidden');
  } catch (error) {
    showError(error.message);
  }
}

setupForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  feedback.className = 'toast hidden';
  const password = document.getElementById('platform-setup-password')?.value || '';
  const confirm = document.getElementById('platform-setup-password-confirm')?.value || '';
  if (password !== confirm) {
    showError('Passwords do not match.');
    return;
  }
  try {
    await api('/setup', {
      method: 'POST',
      body: JSON.stringify({
        setupToken: document.getElementById('platform-setup-token')?.value?.trim() || '',
        displayName: document.getElementById('platform-setup-display-name')?.value?.trim() || '',
        username: document.getElementById('platform-setup-username')?.value?.trim() || '',
        password,
      }),
    });
    window.location.assign('/systems');
  } catch (error) {
    showError(error.message);
  }
});

loginForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  feedback.className = 'toast hidden';
  try {
    await api('/login', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'catalog',
        username: document.getElementById('platform-admin-username')?.value?.trim() || '',
        password: document.getElementById('platform-admin-password')?.value || '',
      }),
    });
    window.location.assign('/systems');
  } catch (error) {
    showError(error.message);
  }
});

bootstrap();
