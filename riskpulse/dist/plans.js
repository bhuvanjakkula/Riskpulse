const STRIPE_URLS = {
  starter: 'https://buy.stripe.com/14AdR1apE5hP5uT7gi2oE0U',
  professional: 'https://buy.stripe.com/14AdR1apE5hP5uT7gi2oE0U',
  business: 'https://buy.stripe.com/28E6ozapEbGdg9xeIK2oE0T',
  enterprise: 'https://buy.stripe.com/5kQ8wHeFUcKh5uTasu2oE0S'
};

const PLAN_LABELS = {
  starter: 'Starter ($199 USD/month)',
  professional: 'Starter ($199 USD/month)',
  business: 'Business ($499 USD/month)',
  enterprise: 'Enterprise ($3,000 USD/month)'
};

const SUPPORT_EMAIL = 'contact@apolloaiglobalcompany.com';
const OWNER_EMAILS = ['bhuvanjakkula@gmail.com', 'bhuvajakkula@gmail.com'];
const getStoredUser = () => { try { return JSON.parse(localStorage.getItem('riskpulse_user')); } catch { return null; } };
const saveStoredUser = (u) => { try { localStorage.setItem('riskpulse_user', JSON.stringify(u)); } catch {} };

function hasDashboardAccess(user) {
  if (!user || !user.email) return false;
  const isOwner = Boolean(user.localOwner) && OWNER_EMAILS.includes(String(user.email).toLowerCase());
  return isOwner || user.subscriptionActive === true;
}

function renderAccessState() {
  const user = getStoredUser();
  const dashLink = document.getElementById('headerDashboardLink');
  const signInLink = document.getElementById('headerSignInLink');
  const pricing = document.getElementById('pricing');
  const existing = document.getElementById('accessBanner');
  if (existing) existing.remove();

  if (user && user.email) {
    if (signInLink) {
      signInLink.textContent = user.email;
      signInLink.href = '/?auth=signin';
    }
  }

  if (hasDashboardAccess(user)) {
    if (dashLink) dashLink.hidden = false;
    const isOwner = Boolean(user.localOwner) && OWNER_EMAILS.includes(user.email.toLowerCase());
    if (pricing) {
      const banner = document.createElement('div');
      banner.id = 'accessBanner';
      banner.className = 'price-card featured';
      banner.style.marginBottom = '28px';
      banner.style.textAlign = 'center';
      banner.innerHTML = isOwner
        ? `<div class="plan-number" style="justify-content:center">OWNER ACCESS</div>
           <h3 style="margin:8px 0">Enterprise Unrestricted</h3>
           <p class="plan-description" style="min-height:0">Owner access active for <strong>${user.email}</strong>.</p>
           <div style="margin-top:16px"><a href="/app" class="button" style="display:inline-flex">Open Dashboard <span>↗</span></a></div>`
        : `<div class="plan-number" style="justify-content:center">SUBSCRIPTION ACTIVE</div>
           <h3 style="margin:8px 0">${PLAN_LABELS[user.plan] || 'Active Plan'}</h3>
           <p class="plan-description" style="min-height:0">Paid subscription active for <strong>${user.email}</strong>.</p>
           <div style="margin-top:16px"><a href="/app" class="button" style="display:inline-flex">Open Dashboard <span>↗</span></a></div>`;
      pricing.prepend(banner);
    }
  } else {
    if (dashLink) dashLink.hidden = true;
  }
}

function showPaywallReason() {
  const params = new URLSearchParams(location.search);
  const notice = document.getElementById('paywallNotice');
  if (!notice) return;

  if (params.get('reason') === 'payment_required') {
    notice.hidden = false;
    notice.innerHTML = `
      <div class="price-card" style="border-color:#ffbd59;background:rgba(48,37,23,0.45);padding:18px 22px">
        <div class="plan-number" style="color:#ffbd59">SUBSCRIPTION REQUIRED</div>
        <p style="margin:8px 0 0;color:#f0f1e9;line-height:1.6">
          <strong>Dashboard access requires an active paid plan.</strong> Please complete checkout for Starter ($199/mo), Business ($499/mo), or Enterprise ($3,000/mo) via Stripe below to unlock RiskPulse.
          Already paid? Contact <a href="mailto:${SUPPORT_EMAIL}" style="color:var(--accent);text-decoration:underline">${SUPPORT_EMAIL}</a>.
        </p>
      </div>
    `;
  }
}

async function handlePaymentReturn() {
  const params = new URLSearchParams(location.search);
  const payment = params.get('payment');
  const plan = params.get('plan');
  const sessionId = params.get('session_id');
  if (payment === 'success' && sessionId) {
    const statusEl = document.getElementById('planStatus');
    try {
      const user = getStoredUser();
      const resp = await fetch('/api/plan/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user?.email, plan: plan || user?.plan || 'starter', sessionId })
      });
      if (resp.ok) {
        const result = await resp.json();
        if (result.subscriptionActive && user) {
          user.plan = result.plan || plan || user.plan;
          user.subscriptionActive = true;
          user.stripeSessionId = sessionId;
          saveStoredUser(user);
          renderAccessState();
          if (statusEl) {
            statusEl.innerHTML = `<div class="price-card featured" style="padding:18px 22px;text-align:center">
              <strong style="color:var(--accent)">Payment confirmed!</strong> Your ${PLAN_LABELS[user.plan] || user.plan} subscription is active.
              <div style="margin-top:12px"><a href="/app" class="button">Open Dashboard <span>↗</span></a></div>
            </div>`;
          }
          return;
        }
      }
    } catch {}
  }
}

showPaywallReason();
renderAccessState();
handlePaymentReturn();

fetch('/api/auth/me')
  .then(r => (r.ok ? r.json() : null))
  .then(data => {
    if (data && data.user) {
      saveStoredUser(data.user);
      renderAccessState();
    }
  })
  .catch(() => {});

const status = document.getElementById('planStatus');
document.querySelectorAll('[data-plan]').forEach(button => {
  button.addEventListener('click', async () => {
    const plan = button.dataset.plan;
    const baseStripeUrl = STRIPE_URLS[plan] || button.dataset.stripe;
    const user = getStoredUser();

    if (!user || !user.email) {
      status.innerHTML = `<div class="price-card" style="padding:18px 22px;border-color:#ffbd59">
        <p style="margin:0 0 12px">Please sign in or create your RiskPulse account first so we can link your Stripe subscription to your email.</p>
        <a href="/?auth=signup" class="button small">Create account / Sign in <span>↗</span></a>
      </div>`;
      status.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const buttons = [...document.querySelectorAll('[data-plan]')];
    buttons.forEach(b => (b.disabled = true));

    try {
      const updatedUser = { ...user, pendingPlan: plan };
      saveStoredUser(updatedUser);

      await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, plan })
      }).catch(() => {});

      const checkoutUrl = new URL(baseStripeUrl);
      checkoutUrl.searchParams.set('prefilled_email', user.email);
      if (user.id) checkoutUrl.searchParams.set('client_reference_id', user.id);

      window.open(checkoutUrl.toString(), '_blank', 'noopener,noreferrer');

      status.innerHTML = `
        <div class="price-card" style="padding:20px 24px;border-color:var(--accent)">
          <div class="plan-number" style="color:var(--accent)">STRIPE CHECKOUT OPENED</div>
          <p style="margin:10px 0;line-height:1.6">
            Complete your payment for <strong>${PLAN_LABELS[plan] || plan}</strong> in Stripe to unlock your RiskPulse dashboard.
            Dashboard access remains locked until payment is completed.
          </p>
          <p style="margin:0;font-size:12px;color:var(--muted)">
            Didn't see the Stripe tab? <a href="${checkoutUrl.toString()}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline">Open Stripe Checkout ↗</a>
            &nbsp;·&nbsp; Need assistance? Email <a href="mailto:${SUPPORT_EMAIL}" style="color:var(--accent);text-decoration:underline">${SUPPORT_EMAIL}</a>.
          </p>
        </div>
      `;
      status.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      status.textContent = error.message || 'Unable to start checkout.';
    } finally {
      buttons.forEach(b => (b.disabled = false));
    }
  });
});
