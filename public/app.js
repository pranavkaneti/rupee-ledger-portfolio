'use strict';

const get = id => document.getElementById(id);
const authScreen = get('auth-screen');
const workspace = get('workspace');
const authForm = get('auth-form');
const transactionForm = get('transaction-form');
const budgetForm = get('budget-form');
const deleteForm = get('delete-form');
const monthInput = get('report-month');
const field = (form, name) => form.elements.namedItem(name);
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const compactRupees = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const colors = ['#635bd6', '#319a8c', '#f5ae55', '#d76b89', '#5484d6', '#9b6fc7', '#6b883e', '#9d685a', '#6c7a90'];

let authMode = 'login';
let categories;
let overview;
let transactionId;
let budgetMonth;
let requestVersion = 0;
let spendingChart;
let flowChart;
let noticeTimer;

function money(paise) {
  return currency.format(paise / 100);
}

function dateLabel(date) {
  return dayName.format(new Date(date + 'T00:00:00Z'));
}

function monthLabel(month) {
  return monthName.format(new Date(month + '-01T00:00:00Z'));
}

function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
}

async function api(path, { method = 'GET', data } = {}) {
  const response = await fetch('/api' + path, {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 204) return;
  const payload = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/') && !workspace.hidden) {
      showAuth('Your session ended. Please sign in again.');
    }
    const error = new Error(payload.error || 'The request failed.');
    error.status = response.status;
    throw error;
  }
  return payload;
}

function setError(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

function setMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  get('auth-title').textContent = registering ? 'Create an account' : 'Sign in';
  get('auth-description').textContent = registering ? 'Start tracking your money in rupees.' : 'Open your personal expense tracker.';
  get('auth-submit').textContent = registering ? 'Create account' : 'Sign in';
  get('auth-switch-label').textContent = registering ? 'Already have an account?' : 'New to Rupee Ledger?';
  get('auth-switch').textContent = registering ? 'Sign in' : 'Create an account';
  get('register-name').hidden = !registering;
  get('password-hint').hidden = !registering;
  field(authForm, 'name').required = registering;
  field(authForm, 'password').minLength = registering ? 12 : 0;
  field(authForm, 'password').autocomplete = registering ? 'new-password' : 'current-password';
  setError(get('auth-error'));
}

function showAuth(message) {
  requestVersion += 1;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  workspace.hidden = true;
  get('startup').hidden = true;
  get('notice').hidden = true;
  authScreen.hidden = false;
  authForm.reset();
  overview = null;
  categories = null;
  setMode('login');
  setError(get('auth-error'), message);
}

async function showWorkspace(user) {
  get('profile-name').textContent = user.name;
  get('avatar').textContent = Array.from(user.name)[0].toLocaleUpperCase('en-IN');
  monthInput.value = today().slice(0, 7);
  get('search').value = '';
  get('filter').value = 'all';
  render({ month: monthInput.value, income: 0, expense: 0, balance: 0, budget: null, spending: [], transactions: [] });
  authScreen.hidden = true;
  workspace.hidden = false;
  get('startup').hidden = true;
  authForm.reset();
  get('new-transaction').disabled = true;
  get('edit-budget').disabled = true;
  await loadMonth();
}

async function loadMonth() {
  if (!monthInput.value || !monthInput.validity.valid) {
    monthInput.value = overview.month;
    return;
  }
  const token = ++requestVersion;
  const month = monthInput.value;
  setError(get('page-error'));
  try {
    const [summary, availableCategories] = await Promise.all([
      api('/overview/' + month),
      categories || api('/categories'),
    ]);
    if (token !== requestVersion) return;
    categories = availableCategories;
    render(summary);
    get('new-transaction').disabled = false;
    get('edit-budget').disabled = false;
  } catch (error) {
    if (token !== requestVersion) return;
    monthInput.value = overview.month;
    setError(get('page-error'), error.message + ' Use the month picker or reload to retry.');
  }
}

function render(summary) {
  overview = summary;
  get('period-label').textContent = monthLabel(summary.month);
  get('total-income').textContent = money(summary.income);
  get('total-expense').textContent = money(summary.expense);
  get('total-balance').textContent = money(summary.balance);
  get('income-detail').textContent = transactionCount(summary.transactions.filter(item => item.type === 'income').length);
  get('expense-detail').textContent = transactionCount(summary.transactions.filter(item => item.type === 'expense').length);
  renderBudget(summary);
  renderCharts(summary);
  renderHistory();
}

function transactionCount(count) {
  return count + (count === 1 ? ' transaction' : ' transactions');
}

function renderBudget({ budget, expense }) {
  get('edit-budget').textContent = budget ? 'Edit budget' : 'Set budget';
  get('budget-description').textContent = budget ? 'Spending limit for the selected month.' : 'Set a spending limit for this month.';
  get('budget-meter').hidden = budget === null;
  if (budget === null) return;
  const difference = budget - expense;
  const progress = get('budget-progress');
  progress.value = Math.min(100, expense / budget * 100);
  progress.classList.toggle('over', difference < 0);
  get('budget-used').textContent = money(expense) + ' of ' + money(budget) + ' spent';
  const remaining = get('budget-remaining');
  remaining.textContent = money(Math.abs(difference)) + (difference < 0 ? ' over budget' : ' remaining');
  remaining.classList.toggle('over', difference < 0);
}

function renderCharts({ spending, income, expense }) {
  spendingChart?.destroy();
  flowChart?.destroy();
  const hasSpending = spending.length > 0;
  const hasFlow = income > 0 || expense > 0;
  const chartReady = typeof Chart === 'function';
  get('spending-empty').hidden = hasSpending;
  get('spending-chart').hidden = !hasSpending;
  get('flow-empty').hidden = hasFlow && chartReady;
  get('flow-chart').hidden = !hasFlow || !chartReady;
  get('flow-empty').textContent = hasFlow ? 'Chart unavailable. See the monthly totals above.' : 'Add a transaction to compare income and expenses.';
  const legend = get('spending-legend');
  legend.replaceChildren();
  for (const [index, [category, amount]] of spending.entries()) {
    const item = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = 'legend-dot';
    dot.dataset.color = index;
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = category;
    const value = document.createElement('strong');
    value.textContent = money(amount);
    item.append(dot, name, value);
    legend.append(item);
  }

  get('spending-canvas').parentElement.hidden = !chartReady;
  if (!chartReady) return;
  const base = { responsive: true, maintainAspectRatio: false, animation: false };
  if (hasSpending) {
    spendingChart = new Chart(get('spending-canvas'), {
      type: 'doughnut',
      data: { labels: spending.map(item => item[0]), datasets: [{ data: spending.map(item => item[1]), backgroundColor: colors, borderWidth: 2 }] },
      options: { ...base, cutout: '70%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: context => context.label + ' · ' + money(context.raw) } } } },
    });
  }
  if (hasFlow) {
    flowChart = new Chart(get('flow-canvas'), {
      type: 'bar',
      data: { labels: ['Income', 'Expenses'], datasets: [{ data: [income, expense], backgroundColor: ['#319a8c', '#635bd6'], borderRadius: 7, maxBarThickness: 52 }] },
      options: {
        ...base,
        scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: value => '₹' + compactRupees.format(value / 100), maxTicksLimit: 5 } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: context => money(context.raw) } } },
      },
    });
  }
}

function renderHistory() {
  if (!overview) return;
  const query = get('search').value.trim().toLowerCase();
  const type = get('filter').value;
  const visible = overview.transactions.filter(item => (type === 'all' || type === item.type)
    && [item.title, item.category].some(text => text.toLowerCase().includes(query)));
  get('result-count').textContent = transactionCount(visible.length);
  get('table-wrap').hidden = !visible.length;
  get('history-empty').hidden = Boolean(visible.length);
  get('history-empty').textContent = overview.transactions.length ? 'No transactions match your filters.' : 'No transactions for ' + monthLabel(overview.month) + '.';
  const rows = visible.map(item => {
    const row = get('transaction-template').content.firstElementChild.cloneNode(true);
    row.querySelector('.row-title').textContent = item.title;
    row.querySelector('.row-category').textContent = item.category;
    row.querySelector('.row-date').textContent = dateLabel(item.date);
    const amount = row.querySelector('.row-amount');
    amount.textContent = (item.type === 'income' ? '+' : '−') + money(item.amountPaise);
    amount.classList.add(item.type);
    const edit = row.querySelector('.edit');
    const remove = row.querySelector('.remove');
    edit.setAttribute('aria-label', 'Edit ' + item.title);
    remove.setAttribute('aria-label', 'Delete ' + item.title);
    edit.addEventListener('click', () => openTransaction(item));
    remove.addEventListener('click', () => {
      transactionId = item.id;
      get('delete-description').textContent = item.title + ' · ' + money(item.amountPaise);
      setError(deleteForm.querySelector('.error'));
      get('delete-dialog').showModal();
    });
    return row;
  });
  get('transaction-rows').replaceChildren(...rows);
}

function categoriesForType(selected) {
  const type = field(transactionForm, 'type').value;
  field(transactionForm, 'category').replaceChildren(...categories[type].map(name => new Option(name, name, false, name === selected)));
}

function openTransaction(item) {
  transactionId = item?.id;
  transactionForm.reset();
  setError(transactionForm.querySelector('.error'));
  get('transaction-title').textContent = item ? 'Edit transaction' : 'Add transaction';
  field(transactionForm, 'title').value = item?.title || '';
  field(transactionForm, 'type').value = item?.type || 'expense';
  categoriesForType(item?.category);
  field(transactionForm, 'amount').value = item ? (item.amountPaise / 100).toFixed(2) : '';
  const currentDate = today();
  field(transactionForm, 'date').value = item?.date || (currentDate.startsWith(overview.month) ? currentDate : overview.month + '-01');
  get('transaction-dialog').showModal();
}

function notify(message) {
  const notice = get('notice');
  clearTimeout(noticeTimer);
  notice.hidden = false;
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 2600);
}

async function runForm(form, action) {
  const buttons = form.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  const errorElement = form.querySelector('.error');
  setError(errorElement);
  try {
    await action(Object.fromEntries(new FormData(form)));
  } catch (error) {
    setError(errorElement, error.message);
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

get('auth-switch').addEventListener('click', () => {
  setMode(authMode === 'login' ? 'register' : 'login');
  field(authForm, authMode === 'register' ? 'name' : 'email').focus();
});
authForm.addEventListener('submit', event => {
  event.preventDefault();
  runForm(authForm, async data => showWorkspace(await api('/auth/' + authMode, { method: 'POST', data })));
});
get('logout').addEventListener('click', async () => {
  try {
    await api('/auth/logout', { method: 'POST' });
    showAuth();
  } catch (error) {
    setError(get('page-error'), error.message);
  }
});
monthInput.addEventListener('change', loadMonth);
get('search').addEventListener('input', renderHistory);
get('filter').addEventListener('change', renderHistory);
for (const link of document.querySelectorAll('.sidebar nav a')) {
  link.addEventListener('click', () => {
    document.querySelector('.sidebar [aria-current]')?.removeAttribute('aria-current');
    link.setAttribute('aria-current', 'location');
  });
}
get('new-transaction').addEventListener('click', () => openTransaction());
field(transactionForm, 'type').addEventListener('change', () => categoriesForType());
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
transactionForm.addEventListener('submit', event => {
  event.preventDefault();
  runForm(transactionForm, async data => {
    const editing = Boolean(transactionId);
    await api(editing ? '/transactions/' + transactionId : '/transactions', { method: editing ? 'PUT' : 'POST', data });
    get('transaction-dialog').close();
    monthInput.value = data.date.slice(0, 7);
    get('search').value = '';
    get('filter').value = 'all';
    await loadMonth();
    get('new-transaction').focus();
    notify(editing ? 'Transaction updated.' : 'Transaction added.');
  });
});
deleteForm.addEventListener('submit', event => {
  event.preventDefault();
  runForm(deleteForm, async () => {
    await api('/transactions/' + transactionId, { method: 'DELETE' });
    get('delete-dialog').close();
    await loadMonth();
    get('search').focus();
    notify('Transaction deleted.');
  });
});
get('edit-budget').addEventListener('click', () => {
  budgetMonth = overview.month;
  setError(budgetForm.querySelector('.error'));
  get('budget-month').textContent = monthLabel(budgetMonth);
  field(budgetForm, 'amount').value = overview.budget ? (overview.budget / 100).toFixed(2) : '';
  get('remove-budget').hidden = overview.budget === null;
  get('budget-dialog').showModal();
});
async function changeBudget(method, data) {
  await api('/budgets/' + budgetMonth, { method, data });
  get('budget-dialog').close();
  await loadMonth();
  notify(method === 'DELETE' ? 'Budget removed.' : 'Budget saved.');
}
budgetForm.addEventListener('submit', event => {
  event.preventDefault();
  runForm(budgetForm, data => changeBudget('PUT', data));
});
get('remove-budget').addEventListener('click', () => runForm(budgetForm, () => changeBudget('DELETE')));

async function start() {
  try {
    await showWorkspace(await api('/me'));
  } catch (error) {
    showAuth(error.status === 401 ? '' : 'Could not reach the server. Reload to try again.');
  }
}
start();
