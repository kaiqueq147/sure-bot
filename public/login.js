// Tela de login: envia e-mail e senha (JSON) e volta para a página pedida.
(() => {
  const form = document.getElementById('login-form');
  const email = document.getElementById('email');
  const password = document.getElementById('password');
  const error = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');
  const reveal = document.getElementById('reveal');

  /** Só caminhos do próprio site (nunca outro domínio). */
  const next = (() => {
    const n = new URLSearchParams(location.search).get('next') || '/';
    return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/';
  })();

  // Já logado: segue direto.
  fetch('/api/me', { cache: 'no-store' }).then((r) => { if (r.ok) location.replace(next); }).catch(() => {});

  try { email.value = localStorage.getItem('lastLogin') || ''; } catch { /* sem storage */ }
  (email.value ? password : email).focus();

  reveal.addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(show));
    reveal.setAttribute('aria-label', show ? 'Esconder senha' : 'Mostrar senha');
    reveal.firstElementChild.style.setProperty('--icon', `url(/icons/ui/${show ? 'eye-off' : 'eye'}.svg)`);
    password.focus();
  });

  const showError = (msg) => {
    error.textContent = msg;
    error.hidden = !msg;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    if (!email.value.trim() || !password.value) {
      showError('Preencha o e-mail e a senha.');
      (email.value.trim() ? password : email).focus();
      return;
    }
    btn.disabled = true;
    btn.classList.add('loading');
    try {
      const res = await fetch('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.value.trim(), password: password.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showError(data.error || 'Não foi possível entrar agora.');
        password.select();
        return;
      }
      try { localStorage.setItem('lastLogin', email.value.trim()); } catch { /* sem storage */ }
      location.replace(next);
    } catch {
      showError('Sem conexão com o servidor. Tente de novo.');
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading');
    }
  });
})();
