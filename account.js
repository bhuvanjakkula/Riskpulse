const OWNER_EMAILS = ['bhuvanjakkula@gmail.com', 'bhuvajakkula@gmail.com'];
const getStoredUser = () => { try { return JSON.parse(localStorage.getItem('riskpulse_user')); } catch { return null; } };

// Immediately hide dashboard until active paid subscription is verified
document.documentElement.style.visibility = 'hidden';

function hasPaidAccess(user) {
  if (!user || !user.email) return false;
  const email = String(user.email).trim().toLowerCase();
  const isOwner = Boolean(user.localOwner) && OWNER_EMAILS.includes(email);
  return isOwner || user.subscriptionActive === true;
}

async function checkSession() {
  let user = getStoredUser();
  try {
    const response = await fetch('/api/auth/me');
    if (response.ok) {
      const data = await response.json();
      if (data && data.user) {
        user = data.user;
        localStorage.setItem('riskpulse_user', JSON.stringify(user));
      }
    }
  } catch {}

  // Strict paywall: unauthenticated users must sign in first
  if (!user || !user.email) {
    location.replace('/?auth=signin&reason=auth_required');
    return;
  }

  // Strict paywall: unpaid users CANNOT access /app
  if (!hasPaidAccess(user)) {
    location.replace('/plans?reason=payment_required');
    return;
  }

  // Access verified — reveal dashboard
  document.documentElement.style.visibility = '';

  const isOwner = Boolean(user.localOwner) && OWNER_EMAILS.includes(user.email.toLowerCase());
  const label = document.getElementById('accountEmail');
  if (label) {
    const badge = isOwner ? 'Owner · Enterprise' : (user.plan ? user.plan.toUpperCase() + ' · Active' : 'Active');
    label.textContent = `${user.email} (${badge})`;
    label.hidden = false;
  }
  const signOutBtn = document.getElementById('signOut');
  if (signOutBtn) {
    signOutBtn.hidden = false;
  }
}

document.getElementById('signOut')?.addEventListener('click', async () => {
  const button = document.getElementById('signOut');
  if (button) button.disabled = true;
  try {
    localStorage.removeItem('riskpulse_user');
    await fetch('/api/auth/signout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
  } catch {}
  location.replace('/');
});

window.addEventListener('pageshow', checkSession);
checkSession();
