'use strict';
// Painel de administração: usuários, acessos, sistema e a própria senha.

const $ = (sel, root = document) => root.querySelector(sel);
let me = null;

/** Chamada à API; toda requisição vai como JSON (o servidor exige para métodos que alteram dados). */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
  });
  if (res.status === 401) {
    location.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
    throw new Error('sessão expirada');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `erro ${res.status}`);
  return data;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}
const icon = (name) => el('i', { class: 'ui', style: `--icon: url(/icons/ui/${name}.svg)` });

const dateFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const fmtDate = (ms) => (ms ? dateFmt.format(new Date(ms)) : '—');
function fmtAgo(ms) {
  if (!ms) return '—';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `há ${s}s`;
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  return fmtDate(ms);
}
function fmtUptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}min` : `${m} min`;
}

let toastTimer;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), error ? 6000 : 3000);
}

function showError(node, msg) {
  node.textContent = msg || '';
  node.hidden = !msg;
}

/** Senha aleatória legível (sem caracteres ambíguos). */
function genPassword(len = 14) {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint32Array(len));
  return Array.from(bytes, (b) => abc[b % abc.length]).join('');
}

// ---------- confirmação ----------
function confirmBox(text, okLabel = 'Confirmar') {
  const dlg = $('#confirm-dialog');
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = okLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

// ---------- abas ----------
const SECTIONS = ['users', 'payments', 'books', 'logins', 'system', 'account'];
const loaders = { users: loadUsers, payments: loadPayments, books: loadBooks, logins: loadLogins, system: loadSystem, account: async () => {} };
let systemTimer;

function openSection(sec) {
  if (!SECTIONS.includes(sec)) sec = 'users';
  for (const tab of document.querySelectorAll('.admin-tab')) tab.setAttribute('aria-selected', String(tab.dataset.sec === sec));
  for (const s of SECTIONS) $(`#sec-${s}`).hidden = s !== sec;
  if (location.hash !== `#${sec}`) history.replaceState(null, '', `#${sec}`);
  clearInterval(systemTimer);
  if (sec === 'system') systemTimer = setInterval(loadSystem, 5000);
  loaders[sec]().catch((err) => toast(err.message, true));
}

// ---------- usuários ----------
let lastUsers = [];
async function loadUsers() {
  const users = await api('/api/admin/users');
  lastUsers = users;
  const tbody = $('#users-table tbody');
  tbody.replaceChildren();
  if (!users.length) tbody.append(el('tr', {}, el('td', { class: 'empty', colspan: 7, text: 'Nenhum usuário.' })));
  for (const u of users) tbody.append(userRow(u));
}

function userRow(u) {
  const self = u.id === me.id;
  const initials = (u.name || u.email).trim().slice(0, 2).toUpperCase();
  const role = el(
    'select',
    { class: 'role-select', 'aria-label': `Papel de ${u.email}`, disabled: self, title: self ? 'Você não pode mudar o próprio papel' : undefined },
    el('option', { value: 'user', text: 'Usuário' }),
    el('option', { value: 'admin', text: 'Administrador' }),
  );
  role.value = u.role;
  role.addEventListener('change', async () => {
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { role: role.value } });
      toast(`Papel de ${u.email} atualizado.`);
    } catch (err) {
      role.value = u.role;
      toast(err.message, true);
    }
    loadUsers().catch(() => {});
  });

  const actions = el(
    'div',
    { class: 'row-actions' },
    el('button', { type: 'button', class: 'icon-btn', title: 'Editar nome', 'aria-label': 'Editar nome', onclick: () => renameUser(u) }, icon('user')),
    el('button', { type: 'button', class: 'icon-btn', title: 'Redefinir senha', 'aria-label': 'Redefinir senha', onclick: () => openReset(u) }, icon('key-round')),
    el('button', { type: 'button', class: 'icon-btn', title: 'Encerrar sessões abertas', 'aria-label': 'Encerrar sessões', onclick: () => revokeUser(u) }, icon('log-out')),
    self
      ? null
      : el('button', { type: 'button', class: 'icon-btn', title: u.active ? 'Desativar' : 'Reativar', 'aria-label': u.active ? 'Desativar' : 'Reativar', onclick: () => toggleActive(u) }, icon(u.active ? 'eye-off' : 'eye')),
    self ? null : el('button', { type: 'button', class: 'icon-btn danger', title: 'Excluir', 'aria-label': 'Excluir', onclick: () => deleteUser(u) }, icon('trash-2')),
  );

  return el(
    'tr',
    {},
    el(
      'td',
      {},
      el(
        'div',
        { class: 'user-cell' },
        el('span', { class: 'avatar', 'aria-hidden': 'true', text: initials }),
        el('div', {}, el('strong', {}, u.name || u.email, self ? el('span', { class: 'you', text: 'você' }) : null), u.name ? el('small', { text: u.email }) : null),
      ),
    ),
    el('td', {}, role),
    el('td', {}, el('span', { class: `badge ${u.active ? 'on' : 'off'}` }, el('span', { class: 'dot' }), u.active ? 'Ativo' : 'Desativado')),
    el('td', {}, accessCell(u)),
    el('td', { title: fmtDate(u.lastLoginAt), text: u.lastLoginAt ? fmtAgo(u.lastLoginAt) : 'nunca' }),
    el('td', { text: fmtDate(u.createdAt) }),
    el('td', {}, actions),
  );
}

// Prazo de acesso: vazio = sem prazo (contas criadas pelo admin); a assinatura em cripto define um prazo.
const dayFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' });
function accessCell(u) {
  const wrap = el('div', { class: 'access-cell' });
  if (u.role === 'admin' || u.paidUntil == null) wrap.append(el('span', { class: 'muted', text: 'Sem prazo' }));
  else {
    const left = u.paidUntil - Date.now();
    wrap.append(el('span', { class: `badge ${left > 0 ? 'on' : 'off'}`, title: fmtDate(u.paidUntil) }, el('span', { class: 'dot' }), left > 0 ? dayFmt.format(new Date(u.paidUntil)) : `Venceu ${dayFmt.format(new Date(u.paidUntil))}`));
  }
  if (u.role !== 'admin') {
    wrap.append(el('button', { type: 'button', class: 'mini-btn', title: 'Somar 30 dias de acesso', onclick: () => setAccess(u, { days: 30 }, `Somar 30 dias ao acesso de ${u.email}?`) }, '+30 dias'));
    if (u.paidUntil != null) wrap.append(el('button', { type: 'button', class: 'mini-btn', title: 'Tirar o prazo (acesso sem vencimento)', onclick: () => setAccess(u, { unlimited: true }, `Deixar ${u.email} sem prazo de acesso?`) }, 'Sem prazo'));
  }
  return wrap;
}
async function setAccess(u, body, question) {
  if (!(await confirmBox(question, 'Confirmar'))) return;
  try {
    await api(`/api/admin/users/${u.id}/access`, { method: 'POST', body });
    toast('Acesso atualizado.');
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- pagamentos ----------
const PAY_STATUS = { pending: ['Aguardando', 'wait'], paid: ['Pago', 'on'], expired: ['Expirada', 'off'] };
async function loadPayments() {
  const data = await api('/api/admin/payments');
  if (!data.ready) $('#pay-info').textContent = 'Pagamento em cripto desligado: defina CRYPTO_RECEIVE_ADDRESS e/ou SOLANA_RECEIVE_ADDRESS nas variáveis do servidor.';
  const tbody = $('#payments-table tbody');
  tbody.replaceChildren();
  if (!data.payments.length) tbody.append(el('tr', {}, el('td', { class: 'empty', colspan: 7, text: 'Nenhuma cobrança ainda.' })));
  for (const p of data.payments) {
    const [label, cls] = PAY_STATUS[p.status] ?? [p.status, 'off'];
    const extra = [p.renewal ? 'renovação' : null, p.used ? 'conta criada' : null, p.manual ? 'manual' : null].filter(Boolean).join(' · ');
    tbody.append(
      el(
        'tr',
        {},
        el('td', { title: fmtDate(p.createdAt), text: fmtAgo(p.createdAt) }),
        el('td', {}, el('div', {}, el('strong', { text: p.email }), extra ? el('small', { class: 'muted', text: ` ${extra}` }) : null)),
        el('td', { text: `${p.asset} · ${p.network ?? '?'}` }),
        el('td', { title: p.note || '', text: `${p.amount}${p.received != null && p.received !== p.amount ? ` (chegou ${p.received})` : ''}` }),
        el('td', {}, el('span', { class: `badge ${cls}` }, el('span', { class: 'dot' }), label)),
        el('td', {}, p.paidAt ? (p.txUrl ? el('a', { href: p.txUrl, target: '_blank', rel: 'noopener', text: fmtDate(p.paidAt) }) : fmtDate(p.paidAt)) : '—'),
        el(
          'td',
          {},
          p.status === 'paid'
            ? null
            : el('button', { type: 'button', class: 'mini-btn', onclick: () => confirmPayment(p) }, 'Confirmar'),
        ),
      ),
    );
  }
}
async function confirmPayment(p) {
  if (!(await confirmBox(`Confirmar manualmente a cobrança de ${p.email} (${p.amount} ${p.asset})? Libera ${p.days} dias de acesso. Faça isso só se o dinheiro chegou na carteira.`, 'Confirmar pagamento'))) return;
  try {
    await api(`/api/admin/payments/${p.id}/confirm`, { method: 'POST' });
    toast('Pagamento confirmado.');
    loadPayments();
  } catch (err) {
    toast(err.message, true);
  }
}

async function renameUser(u) {
  const name = prompt(`Nome de ${u.email}:`, u.name || '');
  if (name === null) return;
  try {
    await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { name } });
    toast('Nome atualizado.');
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
}

async function toggleActive(u) {
  if (u.active && !(await confirmBox(`Desativar ${u.email}? A pessoa sai na hora e não consegue entrar de novo até ser reativada.`, 'Desativar'))) return;
  try {
    await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } });
    toast(u.active ? 'Usuário desativado.' : 'Usuário reativado.');
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
}

async function revokeUser(u) {
  if (!(await confirmBox(`Encerrar todas as sessões abertas de ${u.email}? Será preciso entrar de novo.`, 'Encerrar sessões'))) return;
  try {
    await api(`/api/admin/users/${u.id}/revoke`, { method: 'POST' });
    toast('Sessões encerradas.');
  } catch (err) {
    toast(err.message, true);
  }
}

async function deleteUser(u) {
  if (!(await confirmBox(`Excluir ${u.email} definitivamente? Isso não pode ser desfeito.`, 'Excluir'))) return;
  try {
    await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
    toast('Usuário excluído.');
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
}

// Novo usuário
const userDialog = $('#user-dialog');
$('#all-30').addEventListener('click', async () => {
  const n = lastUsers.filter((u) => u.role !== 'admin' && u.paidUntil == null).length;
  if (!n) return toast('Nenhum usuário sem prazo.');
  if (!(await confirmBox(`Mudar ${n} usuário${n > 1 ? 's' : ''} sem prazo para 30 dias de acesso a partir de hoje? Depois disso, quem não renovar perde o acesso.`, 'Mudar para 30 dias'))) return;
  try {
    const r = await api('/api/admin/users/access-all', { method: 'POST', body: { days: 30 } });
    toast(`${r.changed} usuário${r.changed === 1 ? '' : 's'} agora com 30 dias.`);
    loadUsers();
  } catch (err) {
    toast(err.message, true);
  }
});
$('#new-user').addEventListener('click', () => {
  $('#user-form').reset();
  $('#u-password').value = genPassword();
  showError($('#u-error'), '');
  userDialog.showModal();
  $('#u-name').focus();
});
$('#u-gen').addEventListener('click', () => ($('#u-password').value = genPassword()));
$('#user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    name: $('#u-name').value.trim(),
    email: $('#u-email').value.trim(),
    password: $('#u-password').value,
    role: $('#user-form').querySelector('input[name="u-role"]:checked').value,
  };
  if (!body.email) return showError($('#u-error'), 'Informe o e-mail ou usuário.');
  if (body.password.length < 8) return showError($('#u-error'), 'A senha precisa ter pelo menos 8 caracteres.');
  try {
    await api('/api/admin/users', { method: 'POST', body });
    userDialog.close();
    toast(`Usuário criado. Passe a senha provisória para ${body.email} por um canal seguro.`);
    loadUsers();
  } catch (err) {
    showError($('#u-error'), err.message);
  }
});

// Redefinir senha
const resetDialog = $('#reset-dialog');
let resetTarget = null;
function openReset(u) {
  resetTarget = u;
  $('#reset-form').reset();
  $('#reset-who').textContent = `Conta: ${u.email}`;
  $('#r-password').value = genPassword();
  showError($('#r-error'), '');
  resetDialog.showModal();
}
$('#r-gen').addEventListener('click', () => ($('#r-password').value = genPassword()));
$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('#r-password').value;
  if (password.length < 8) return showError($('#r-error'), 'A senha precisa ter pelo menos 8 caracteres.');
  try {
    await api(`/api/admin/users/${resetTarget.id}/password`, { method: 'POST', body: { password } });
    resetDialog.close();
    toast('Senha redefinida.');
  } catch (err) {
    showError($('#r-error'), err.message);
  }
});

for (const btn of document.querySelectorAll('[data-close]')) btn.addEventListener('click', () => btn.closest('dialog').close());
for (const dlg of document.querySelectorAll('dialog.modal')) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
}

// ---------- casas exclusivas ----------
const BOOK_COLOR = {
  polymarket: '#2d6cf6', thunderpick: '#a855f7', duel: '#f97316', cloudbet: '#10b981', golazo: '#16a34a', stake: '#1475e1',
  play99: '#e11d74', br365: '#0ea5a4', fut365: '#84cc16', chute: '#facc15', oddsturbo: '#f4511e', bingoemcasa: '#f2793d',
  altenar: '#22b8cf', trunfo: '#ef2b2b', velvetspin: '#50e258', betarobet: '#7c3aed', betou: '#fe8e00', spartans: '#b91c1c',
  apexium: '#b750fb', kalshi: '#01cd8e', jugabet: '#b9e113', pimba: '#5ff67a',
};
const bookLogo = (id) => el('img', { class: 'xb-logo', src: `/icons/books/${id}.png`, alt: '', width: 28, height: 28, loading: 'lazy' });
let booksState = null;

async function loadBooks() {
  const [data, users] = await Promise.all([api('/api/admin/books'), api('/api/admin/users')]);
  booksState = { ...data, users };
  renderBooks();
}

function renderBooks() {
  const { books, exclusive, grants, users, disabled = [], configured = [] } = booksState;
  const ex = new Set(exclusive);
  const dis = new Set(disabled);
  const conf = new Set(configured);
  const names = Object.fromEntries(books.map((b) => [b.id, b.name]));

  // Casas removidas: sem consulta e sem dados (nem no servidor, nem no painel).
  $('#xb-removed-count').textContent = dis.size ? `${dis.size} removida${dis.size === 1 ? '' : 's'}` : 'Nenhuma: todas são consultadas';
  $('#xb-disabled').replaceChildren(
    ...books.map((b) => {
      const removed = dis.has(b.id);
      const hasSource = conf.has(b.id);
      const label = removed ? 'Removida' : hasSource ? 'No ar' : 'Sem fonte';
      return el(
        'button',
        {
          type: 'button',
          class: `xb-book${removed ? ' on' : ''}${hasSource ? '' : ' nosource'}`,
          style: `--b: ${removed ? '#ff5d6c' : BOOK_COLOR[b.id] || '#55a6ff'}`,
          'aria-pressed': String(removed),
          title: removed
            ? 'Removida: clique para religar e voltar a consultar a casa'
            : hasSource
              ? 'No ar: clique para remover (parar as consultas e apagar os dados dela)'
              : 'Sem fonte configurada neste servidor: marcar como removida vale quando a fonte for ligada no ambiente',
          onclick: () => toggleDisabled(b.id),
        },
        bookLogo(b.id),
        el('span', { class: 'xb-name', text: b.name }),
        el('span', { class: 'xb-state' }, icon(removed ? 'circle-x' : hasSource ? 'eye' : 'eye-off'), label),
      );
    }),
  );

  $('#xb-count').textContent = ex.size ? `${ex.size} de ${books.length} exclusivas` : 'Nenhuma: todos veem todas as casas';

  $('#xb-books').replaceChildren(
    ...books.map((b) =>
      el(
        'button',
        {
          type: 'button',
          class: `xb-book${ex.has(b.id) ? ' on' : ''}`,
          style: `--b: ${BOOK_COLOR[b.id] || '#55a6ff'}`,
          'aria-pressed': String(ex.has(b.id)),
          title: ex.has(b.id) ? 'Exclusiva: clique para liberar para todos' : 'Para todos: clique para tornar exclusiva',
          onclick: () => toggleExclusive(b.id),
        },
        bookLogo(b.id),
        el('span', { class: 'xb-name', text: b.name }),
        el('span', { class: 'xb-state' }, icon(ex.has(b.id) ? 'lock' : 'eye'), ex.has(b.id) ? 'Exclusiva' : 'Todos'),
      ),
    ),
  );

  const table = $('#xb-table');
  const people = users.filter((u) => u.role !== 'admin');
  if (!ex.size) {
    table.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { class: 'empty', text: 'Marque acima as casas que devem ser exclusivas.' }))));
    return;
  }
  const cols = [...ex].sort((a, b) => (names[a] || a).localeCompare(names[b] || b));
  const head = el(
    'thead',
    {},
    el(
      'tr',
      {},
      el('th', { text: 'Usuário' }),
      ...cols.map((id) => el('th', { class: 'xb-col', style: `--b: ${BOOK_COLOR[id] || '#55a6ff'}` }, el('span', { class: 'xb-colhead' }, bookLogo(id), el('small', { text: names[id] || id })))),
      el('th', { class: 'xb-col', text: 'Todas' }),
    ),
  );
  const body = el('tbody');
  if (!people.length) body.append(el('tr', {}, el('td', { class: 'empty', colspan: cols.length + 2, text: 'Nenhum usuário comum. Administradores já veem todas as casas.' })));
  for (const u of people) {
    const mine = new Set(grants[u.id] || []);
    const save = async (next) => {
      try {
        const r = await api(`/api/admin/users/${u.id}/books`, { method: 'PUT', body: { books: [...next] } });
        grants[u.id] = r.books;
        toast(`Casas de ${u.name || u.email} atualizadas.`);
      } catch (err) {
        toast(err.message, true);
      }
      renderBooks();
    };
    const all = cols.every((id) => mine.has(id));
    body.append(
      el(
        'tr',
        { class: u.active ? '' : 'inactive' },
        el(
          'td',
          {},
          el(
            'div',
            { class: 'user-cell' },
            el('span', { class: 'avatar', 'aria-hidden': 'true', text: (u.name || u.email).trim().slice(0, 2).toUpperCase() }),
            el('div', {}, el('strong', { text: u.name || u.email }), u.name ? el('small', { text: u.email }) : null),
          ),
        ),
        ...cols.map((id) =>
          el(
            'td',
            { class: 'xb-col', style: `--b: ${BOOK_COLOR[id] || '#55a6ff'}` },
            el(
              'label',
              { class: 'xb-switch', title: `${names[id] || id} para ${u.name || u.email}` },
              el('input', {
                type: 'checkbox',
                checked: mine.has(id),
                'aria-label': `${names[id] || id} para ${u.email}`,
                onchange: (e) => {
                  const next = new Set(mine);
                  if (e.target.checked) next.add(id);
                  else next.delete(id);
                  save(next);
                },
              }),
              el('span', { class: 'xb-track' }),
            ),
          ),
        ),
        el(
          'td',
          { class: 'xb-col' },
          el('button', {
            type: 'button',
            class: 'btn-ghost xb-all',
            text: all ? 'Tirar todas' : 'Liberar todas',
            onclick: () => save(all ? new Set([...mine].filter((b) => !ex.has(b))) : new Set([...mine, ...cols])),
          }),
        ),
      ),
    );
  }
  table.replaceChildren(head, body);
}

async function toggleDisabled(id) {
  const dis = new Set(booksState.disabled || []);
  const remove = !dis.has(id);
  const name = booksState.books.find((b) => b.id === id)?.name || id;
  const msg = remove
    ? `Remover ${name}? As fontes param agora e nada dela é consultado nem aparece no painel.`
    : `Religar ${name}? As fontes voltam a consultar a casa agora.`;
  if (!(await confirmBox(msg, remove ? 'Remover' : 'Religar'))) return;
  if (remove) dis.add(id);
  else dis.delete(id);
  try {
    const r = await api('/api/admin/books/disabled', { method: 'PUT', body: { disabled: [...dis] } });
    booksState.disabled = r.disabled;
    toast(remove ? `${name} removida.` : `${name} religada.`);
  } catch (err) {
    toast(err.message, true);
  }
  renderBooks();
}

async function toggleExclusive(id) {
  const ex = new Set(booksState.exclusive);
  const on = !ex.has(id);
  const name = booksState.books.find((b) => b.id === id)?.name || id;
  if (on && !(await confirmBox(`Tornar ${name} exclusiva? Ela some na hora do painel de quem não estiver liberado.`, 'Tornar exclusiva'))) return;
  if (on) ex.add(id);
  else ex.delete(id);
  try {
    const r = await api('/api/admin/books', { method: 'PUT', body: { exclusive: [...ex] } });
    booksState.exclusive = r.exclusive;
    toast(on ? `${name} agora é exclusiva.` : `${name} voltou a aparecer para todos.`);
  } catch (err) {
    toast(err.message, true);
  }
  renderBooks();
}

// ---------- acessos ----------
async function loadLogins() {
  const rows = await api('/api/admin/logins');
  const tbody = $('#logins-table tbody');
  tbody.replaceChildren();
  if (!rows.length) tbody.append(el('tr', {}, el('td', { class: 'empty', colspan: 4, text: 'Nenhuma tentativa registrada.' })));
  for (const r of rows) {
    tbody.append(
      el(
        'tr',
        {},
        el('td', { title: fmtDate(r.at), text: fmtAgo(r.at) }),
        el('td', { text: r.email || '—' }),
        el('td', { text: r.ip || '—' }),
        el('td', {}, el('span', { class: `badge ${r.ok ? 'on' : 'off'}` }, el('span', { class: 'dot' }), r.ok ? 'Entrou' : r.reason || 'falhou')),
      ),
    );
  }
}

// ---------- sistema ----------
const STATE_LABEL = { connected: ['on', 'Conectada'], connecting: ['warn', 'Conectando'], degraded: ['warn', 'Instável'], idle: ['', 'Parada'], disconnected: ['off', 'Desconectada'], error: ['off', 'Erro'] };
const stat = (label, value, sub) => el('div', { class: 'stat' }, el('small', { text: label }), el('strong', { text: String(value) }), sub ? el('span', { text: sub }) : null);

async function loadSystem() {
  const s = await api('/api/admin/system');
  const env = [s.production ? 'Produção' : 'Desenvolvimento', s.railway ? `Railway (${s.railway.environment}${s.railway.service ? ` · ${s.railway.service}` : ''})` : 'local', `Node ${s.node}`, s.platform, `v${s.version}`];
  $('#sys-env').textContent = env.join(' · ');
  const ok = s.sources.filter((x) => x.state === 'connected').length;
  $('#sys-stats').replaceChildren(
    stat('No ar há', fmtUptime(s.uptimeS), `desde ${fmtDate(s.startedAt)}`),
    stat('Memória', `${s.memoryMb.rss} MB`, `heap ${s.memoryMb.heap} MB`),
    stat('Painéis abertos', s.clients, 'conexões ao vivo'),
    stat('Fontes', `${ok}/${s.sources.length}`, 'conectadas'),
    stat('Odds', s.quotes.toLocaleString('pt-BR'), 'cotações em memória'),
    stat('Oportunidades', s.opportunities, `${s.ev} EV+ · ${s.promos} promoções`),
    stat('Histórico', s.persistence ? 'Ligado' : 'Desligado', s.railway && !s.railway.volume ? 'sem volume: perde ao reiniciar' : 'SQLite'),
  );
  const tbody = $('#sources-table tbody');
  tbody.replaceChildren();
  for (const src of s.sources) {
    const [cls, label] = STATE_LABEL[src.state] || ['', src.state];
    tbody.append(
      el(
        'tr',
        {},
        el('td', {}, el('strong', { text: src.book })),
        el('td', {}, el('span', { class: `badge ${cls}` }, el('span', { class: 'dot' }), label)),
        el('td', { text: String(src.quotes ?? 0) }),
        el('td', { title: fmtDate(src.lastMessageAt), text: fmtAgo(src.lastMessageAt) }),
        el('td', { class: 'muted', text: src.detail || '' }),
      ),
    );
  }
}

// ---------- minha conta ----------
$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#pw-error');
  const current = $('#pw-current').value;
  const next = $('#pw-next').value;
  if (!current) return showError(err, 'Informe a senha atual.');
  if (next.length < 8) return showError(err, 'A nova senha precisa ter pelo menos 8 caracteres.');
  if (next !== $('#pw-next2').value) return showError(err, 'As duas senhas novas não batem.');
  try {
    await api('/api/me/password', { method: 'POST', body: { current, next } });
    showError(err, '');
    $('#pw-form').reset();
    toast('Senha alterada.');
  } catch (e2) {
    showError(err, e2.message);
  }
});

// ---------- sair ----------
$('#logout').addEventListener('click', async () => {
  try {
    await api('/auth/logout', { method: 'POST' });
  } finally {
    location.replace('/login');
  }
});

// ---------- início ----------
(async () => {
  try {
    me = await api('/api/me');
  } catch {
    return;
  }
  if (me.role !== 'admin') return location.replace('/');
  $('#who-name').textContent = me.name || me.email;
  for (const tab of document.querySelectorAll('.admin-tab')) tab.addEventListener('click', () => openSection(tab.dataset.sec));
  window.addEventListener('hashchange', () => openSection(location.hash.slice(1)));
  openSection(location.hash.slice(1) || 'users');
})();
