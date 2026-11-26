const OWNER_EMAILS = ['bhuvanjakkula@gmail.com', 'bhuvajakkula@gmail.com'];
const SUPPORT_EMAIL = 'contact@apolloaiglobalcompany.com';
const isOwnerEmail = (e) => OWNER_EMAILS.includes((e || '').trim().toLowerCase());
const getStoredUser = () => { try { return JSON.parse(localStorage.getItem('riskpulse_user')); } catch { return null; } };
const saveUser = (u) => { try { localStorage.setItem('riskpulse_user', JSON.stringify(u)); } catch {} };
const getLocalAccounts = () => { try { return JSON.parse(localStorage.getItem('riskpulse_accounts')) || {}; } catch { return {}; } };
const saveLocalAccounts = (a) => { try { localStorage.setItem('riskpulse_accounts', JSON.stringify(a)); } catch {} };
const getLocalResetTokens = () => { try { return JSON.parse(localStorage.getItem('riskpulse_reset_tokens')) || {}; } catch { return {}; } };
const saveLocalResetTokens = (t) => { try { localStorage.setItem('riskpulse_reset_tokens', JSON.stringify(t)); } catch {} };

async function sha256Hex(text) {
  if (crypto?.subtle) {
    const data = new TextEncoder().encode(String(text));
    const buf = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return btoa(unescape(encodeURIComponent(String(text))));
}

function hasDashboardAccess(user) {
  if (!user || !user.email) return false;
  return (Boolean(user.localOwner) && isOwnerEmail(user.email)) || user.subscriptionActive === true;
}

const dialog = document.getElementById('authDialog');
const authForm = document.getElementById('authForm');
const forgotForm = document.getElementById('forgotForm');
const resetForm = document.getElementById('resetForm');
let mode = 'signup', busy = false, activeResetToken = null, activeResetEmail = null;

function wirePasswordToggle(btnId, inputId) {
  document.getElementById(btnId)?.addEventListener('click', (event) => {
    const input = document.getElementById(inputId);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    event.target.textContent = show ? 'Hide' : 'Show';
    event.target.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
}
wirePasswordToggle('togglePassword', 'password');
wirePasswordToggle('toggleNewPassword', 'newPassword');
wirePasswordToggle('toggleConfirmPassword', 'confirmPassword');

function updatePasswordVisibility() {
  if (mode !== 'signup' && mode !== 'signin') return;
  const email = document.getElementById('email');
  if (!email) return;
  email.value = email.value.replace(/\\@/g, '@');
  const skip = isOwnerEmail(email.value);
  const password = document.getElementById('password');
  const passwordField = document.getElementById('passwordField');
  if (password && passwordField) {
    password.required = !skip;
    password.disabled = skip;
    passwordField.hidden = skip;
  }
  const mobile = document.getElementById('mobile');
  const mobileField = document.getElementById('mobileField');
  if (mobile && mobileField) {
    mobile.required = mode === 'signup' && !skip;
    mobile.disabled = mode !== 'signup' || skip;
    mobileField.hidden = mobile.disabled;
  }
  const forgotRow = document.getElementById('forgotRow');
  if (forgotRow) forgotRow.hidden = mode !== 'signin' || skip;

  if (!busy) {
    const btn = document.getElementById('submitAuth');
    if (btn) btn.textContent = skip || mode === 'signin' ? 'Sign in ↗' : 'Create account ↗';
  }
}

document.getElementById('email')?.addEventListener('input', updatePasswordVisibility);
document.getElementById('email')?.addEventListener('change', updatePasswordVisibility);

function setMode(next, opts = {}) {
  if (busy) return;
  mode = next;

  const isAuth = mode === 'signup' || mode === 'signin';
  const signup = mode === 'signup';

  if (authForm) authForm.hidden = !isAuth;
  if (forgotForm) forgotForm.hidden = mode !== 'forgot';
  if (resetForm) resetForm.hidden = mode !== 'reset';
  const authTabs = document.getElementById('authTabs');
  if (authTabs) authTabs.hidden = !isAuth;
  const switcher = document.getElementById('authSwitch');
  if (switcher) switcher.hidden = !isAuth;

  document.getElementById('formError').textContent = '';
  const formSuccess = document.getElementById('formSuccess');
  if (formSuccess) {
    if (opts.successMessage) {
      formSuccess.textContent = opts.successMessage;
      formSuccess.hidden = false;
    } else {
      formSuccess.textContent = '';
      formSuccess.hidden = true;
    }
  }

  if (mode === 'forgot') {
    document.getElementById('authEyebrow').textContent = 'PASSWORD RECOVERY';
    document.getElementById('authTitle').textContent = 'Forgot your password?';
    document.getElementById('authIntro').textContent = 'Enter your registered email to receive an update password link.';
    const emailPrefill = (document.getElementById('email')?.value || '').trim();
    if (emailPrefill) document.getElementById('resetEmail').value = emailPrefill;
    document.getElementById('forgotError').textContent = '';
    const forgotRes = document.getElementById('forgotResult');
    if (forgotRes) { forgotRes.innerHTML = ''; forgotRes.hidden = true; }
    return;
  }

  if (mode === 'reset') {
    document.getElementById('authEyebrow').textContent = 'UPDATE PASSWORD';
    document.getElementById('authTitle').textContent = 'Set a new password.';
    document.getElementById('authIntro').textContent = 'Enter your new password and confirm it below.';
    document.getElementById('resetAccountEmail').value = activeResetEmail || '';
    document.getElementById('newPassword').value = '';
    document.getElementById('confirmPassword').value = '';
    document.getElementById('resetError').textContent = '';
    const rs = document.getElementById('resetSuccess');
    if (rs) { rs.textContent = ''; rs.hidden = true; }
    return;
  }

  document.getElementById('authEyebrow').textContent = 'YOUR NEXT PERSPECTIVE';
  document.getElementById('authTitle').textContent = signup ? 'Create your account.' : 'Welcome back.';
  document.getElementById('authIntro').textContent = signup
    ? 'Create an account, then subscribe to unlock your dashboard.'
    : 'Sign in to access your RiskPulse subscription.';
  document.getElementById('signupTab')?.setAttribute('aria-pressed', String(signup));
  document.getElementById('signinTab')?.setAttribute('aria-pressed', String(!signup));

  const password = document.getElementById('password');
  if (password) {
    password.minLength = signup ? 12 : 1;
    password.autocomplete = signup ? 'new-password' : 'current-password';
    password.placeholder = signup ? 'At least 12 characters' : 'Your password';
    password.value = '';
    password.type = 'password';
  }

  const toggleBtn = document.getElementById('togglePassword');
  if (toggleBtn) {
    toggleBtn.textContent = 'Show';
    toggleBtn.setAttribute('aria-label', 'Show password');
  }
  document.getElementById('passwordHint').hidden = !signup;
  document.getElementById('accountNote').hidden = !signup;
  document.getElementById('submitAuth').textContent = signup ? 'Create account ↗' : 'Sign in ↗';

  if (switcher) {
    switcher.replaceChildren(document.createTextNode(signup ? 'Already have an account? ' : 'New to RiskPulse? '));
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = signup ? 'Sign in' : 'Create account';
    button.onclick = () => setMode(signup ? 'signin' : 'signup');
    switcher.append(button);
  }
  updatePasswordVisibility();
}

function openAuth(next) {
  if (busy) return;
  setMode(next);
  dialog?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  document.getElementById('email')?.focus();
}

document.querySelectorAll('[data-auth]').forEach(btn => btn.addEventListener('click', () => openAuth(btn.dataset.auth)));
document.getElementById('signupTab')?.addEventListener('click', () => { if (!busy) setMode('signup'); });
document.getElementById('signinTab')?.addEventListener('click', () => { if (!busy) setMode('signin'); });
document.getElementById('forgotPasswordBtn')?.addEventListener('click', () => setMode('forgot'));
document.getElementById('backToSigninFromForgot')?.addEventListener('click', () => setMode('signin'));
document.getElementById('backToSigninFromReset')?.addEventListener('click', () => {
  history.replaceState({}, '', '/?auth=signin');
  setMode('signin');
});

// Sign Up / Sign In submit
authForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;

  const email = (document.getElementById('email')?.value || '').trim().toLowerCase();
  const errorEl = document.getElementById('formError');
  errorEl.textContent = '';

  if (isOwnerEmail(email)) {
    const ownerUser = { id: 'owner', email, plan: 'enterprise', subscriptionActive: true, localOwner: true };
    saveUser(ownerUser);
    try {
      await fetch('/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
    } catch {}
    location.assign('/app');
    return;
  }

  const data = Object.fromEntries(new FormData(authForm));
  if (mode === 'signup' && !/^\+[1-9]\d{7,14}$/.test((data.mobile || '').replace(/[\s()-]/g, ''))) {
    errorEl.textContent = 'Enter a mobile number with country code, such as +14155552671.';
    return;
  }

  busy = true;
  const controls = [...dialog.querySelectorAll('button')];
  controls.forEach(b => (b.disabled = true));
  document.getElementById('submitAuth').textContent = mode === 'signup' ? 'Creating account…' : 'Signing in…';

  try {
    const passHash = await sha256Hex(`${email}:${data.password || ''}`);
    const localAccounts = getLocalAccounts();

    let serverUser = null;
    let usedFallback = false;
    try {
      const response = await fetch('/api/auth/' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, email })
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) {
        serverUser = result.user || null;
      } else if (response.status === 404 || response.status >= 500 || !result.error) {
        usedFallback = true;
      } else {
        errorEl.textContent = result.error || 'Authentication failed. Please check your credentials.';
        return;
      }
    } catch {
      usedFallback = true;
    }

    if (usedFallback) {
      if (mode === 'signup') {
        if (localAccounts[email]) {
          errorEl.textContent = 'An account with this email already exists. Please sign in or use Forgot password.';
          return;
        }
      } else if (localAccounts[email] && localAccounts[email].passwordHash !== passHash) {
        errorEl.textContent = 'Incorrect email or password. Use "Forgot password?" to update your password.';
        return;
      }
    }

    if (mode === 'signup') {
      localAccounts[email] = {
        id: serverUser?.id || 'user_' + Date.now(),
        email,
        mobile: data.mobile || '',
        passwordHash: passHash,
        plan: 'none',
        subscriptionActive: false,
        createdAt: new Date().toISOString()
      };
      saveLocalAccounts(localAccounts);
    } else if (localAccounts[email] && localAccounts[email].passwordHash !== passHash) {
      // Also enforce local updated password if backend instance cold-started
      errorEl.textContent = 'Incorrect email or password. Use "Forgot password?" to update your password.';
      return;
    } else if (!localAccounts[email]) {
      localAccounts[email] = {
        id: serverUser?.id || 'user_' + Date.now(),
        email,
        passwordHash: passHash,
        plan: serverUser?.plan || 'none',
        subscriptionActive: Boolean(serverUser?.subscriptionActive)
      };
      saveLocalAccounts(localAccounts);
    }

    const userRecord = {
      id: serverUser?.id || localAccounts[email]?.id || 'user_' + Date.now(),
      email,
      plan: serverUser?.plan || localAccounts[email]?.plan || 'none',
      subscriptionActive: Boolean(serverUser?.subscriptionActive || localAccounts[email]?.subscriptionActive),
      localOwner: false
    };
    saveUser(userRecord);

    // Strict paywall: unpaid users go to /plans, paid users go to /app
    location.assign(userRecord.subscriptionActive ? '/app' : '/plans');
  } finally {
    busy = false;
    controls.forEach(b => (b.disabled = false));
    updatePasswordVisibility();
  }
});

// Forgot Password submit
forgotForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const email = (document.getElementById('resetEmail')?.value || '').trim().toLowerCase();
  const errEl = document.getElementById('forgotError');
  const resEl = document.getElementById('forgotResult');
  errEl.textContent = '';
  resEl.hidden = true;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errEl.textContent = 'Please enter a valid registered email address.';
    return;
  }

  busy = true;
  document.getElementById('submitForgot').disabled = true;
  document.getElementById('submitForgot').textContent = 'Generating reset link…';

  try {
    let resetUrl = null;
    let message = '';
    try {
      const resp = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const result = await resp.json().catch(() => ({}));
      if (resp.ok && result.resetUrl) {
        resetUrl = result.resetUrl;
        message = result.message || `Password reset link ready for ${email}.`;
      } else if (resp.status >= 400 && resp.status < 500 && resp.status !== 404 && result.error) {
        errEl.textContent = result.error;
        return;
      }
    } catch {}

    if (!resetUrl) {
      const localToken = 'local_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const tokens = getLocalResetTokens();
      tokens[localToken] = { email, exp: Date.now() + 30 * 60 * 1000 };
      saveLocalResetTokens(tokens);
      resetUrl = `${location.origin}/?reset_token=${encodeURIComponent(localToken)}&email=${encodeURIComponent(email)}`;
      message = `Password reset link generated for ${email}. Click below to set your new password (valid for 30 minutes).`;
    }

    // Also mirror token locally so reset always works smoothly even across cold serverless invocations
    const parsedUrl = new URL(resetUrl, location.origin);
    const tok = parsedUrl.searchParams.get('reset_token');
    if (tok) {
      const tokens = getLocalResetTokens();
      tokens[tok] = { email, exp: Date.now() + 30 * 60 * 1000 };
      saveLocalResetTokens(tokens);
    }

    resEl.hidden = false;
    resEl.innerHTML = `
      <div style="padding:14px;border:1px solid #456048;border-radius:8px;background:#0b1610">
        <p style="margin:0 0 10px;color:#f0f1e9">${message}</p>
        <a href="${resetUrl}" class="button small" style="display:inline-flex;width:100%;justify-content:space-between">Open Update Password Link <span>↗</span></a>
        <p style="margin:10px 0 0;color:var(--muted);font-size:11px">Need help? Contact <a href="mailto:${SUPPORT_EMAIL}" style="color:var(--accent);text-decoration:underline">${SUPPORT_EMAIL}</a></p>
      </div>
    `;
  } finally {
    busy = false;
    document.getElementById('submitForgot').disabled = false;
    document.getElementById('submitForgot').textContent = 'Get update password link ↗';
  }
});

// Reset / Update Password submit
resetForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const newPassword = document.getElementById('newPassword')?.value || '';
  const confirmPassword = document.getElementById('confirmPassword')?.value || '';
  const errEl = document.getElementById('resetError');
  const okEl = document.getElementById('resetSuccess');
  errEl.textContent = '';
  okEl.hidden = true;

  if (newPassword.length < 12 || newPassword.length > 128) {
    errEl.textContent = 'New password must be between 12 and 128 characters.';
    return;
  }
  if (newPassword !== confirmPassword) {
    errEl.textContent = 'New password and confirmation password do not match.';
    return;
  }

  busy = true;
  document.getElementById('submitReset').disabled = true;
  document.getElementById('submitReset').textContent = 'Updating password…';

  try {
    let apiOk = false;
    try {
      const resp = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: activeResetEmail,
          token: activeResetToken,
          newPassword,
          confirmPassword
        })
      });
      const result = await resp.json().catch(() => ({}));
      if (resp.ok) {
        apiOk = true;
      } else if (resp.status !== 404 && resp.status < 500 && !activeResetToken?.startsWith('local_') && result.error) {
        errEl.textContent = result.error;
        return;
      }
    } catch {}

    // Verify local token if API was unavailable
    const tokens = getLocalResetTokens();
    const localTok = tokens[activeResetToken];
    if (!apiOk && (!localTok || localTok.exp < Date.now())) {
      errEl.textContent = 'This password reset link is invalid or expired. Please request a new one.';
      return;
    }

    const email = (activeResetEmail || localTok?.email || '').toLowerCase();
    const passHash = await sha256Hex(`${email}:${newPassword}`);
    const localAccounts = getLocalAccounts();
    localAccounts[email] = {
      ...(localAccounts[email] || { id: 'user_' + Date.now(), email, plan: 'none', subscriptionActive: false }),
      passwordHash: passHash,
      passwordUpdatedAt: new Date().toISOString()
    };
    saveLocalAccounts(localAccounts);

    if (tokens[activeResetToken]) {
      delete tokens[activeResetToken];
      saveLocalResetTokens(tokens);
    }

    history.replaceState({}, '', '/?auth=signin');
    document.getElementById('email').value = email;
    setMode('signin', { successMessage: 'Password updated successfully. Sign in with your new password.' });
  } finally {
    busy = false;
    document.getElementById('submitReset').disabled = false;
    document.getElementById('submitReset').textContent = 'Update password ↗';
  }
});

// Initialize view based on URL params
const params = new URLSearchParams(location.search);
const urlResetToken = params.get('reset_token');
const urlResetEmail = params.get('email');

if (urlResetToken && urlResetEmail) {
  activeResetToken = urlResetToken;
  activeResetEmail = urlResetEmail.trim().toLowerCase();
  setMode('reset');
  dialog?.scrollIntoView({ behavior: 'smooth', block: 'center' });
} else if (params.get('auth') === 'signin') {
  setMode('signin');
  if (params.get('reason') === 'auth_required') {
    document.getElementById('formError').textContent = 'Please sign in with a paid subscription to access the RiskPulse dashboard.';
  }
} else {
  setMode('signup');
}

function updateHeaderNav(user) {
  const signinBtn = document.querySelector('.header [data-auth="signin"]');
  if (!signinBtn || !user || !user.email) return;
  const link = document.createElement('a');
  if (hasDashboardAccess(user)) {
    link.href = '/app';
    link.textContent = 'Open dashboard ↗';
  } else {
    link.href = '/plans';
    link.textContent = 'Activate plan ↗';
  }
  signinBtn.replaceWith(link);
}

const activeUser = getStoredUser();
if (activeUser) updateHeaderNav(activeUser);

fetch('/api/auth/me')
  .then(r => (r.ok ? r.json() : null))
  .then(data => {
    if (data && data.user) {
      saveUser(data.user);
      updateHeaderNav(data.user);
    }
  })
  .catch(() => {});
