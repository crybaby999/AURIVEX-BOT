/* AURIVEX demo admin console. Actions only change simulated data. */

const TOKEN_KEY = "aurivex_admin_token";
let token = sessionStorage.getItem(TOKEN_KEY) || "";
let overview = null;
let toastTimer = null;

const STATUS_META = {
  pending_review: { label: "Pending review", cls: "status-pending" },
  pending: { label: "Pending", cls: "status-pending" },
  approved: { label: "Approved", cls: "status-approved" },
  active: { label: "Active", cls: "status-active" },
  completed: { label: "Completed", cls: "status-completed" },
  rejected: { label: "Rejected", cls: "status-rejected" },
  cancelled: { label: "Cancelled", cls: "status-cancelled" },
};

function statusMeta(status) {
  return STATUS_META[status] ?? { label: String(status), cls: "status-cancelled" };
}

function badge(status) {
  const meta = statusMeta(status);
  return `<span class="status-badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function money(value, decimals = 2) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Number(value) || 0);
}

function formatDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function showToast(message, isError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 4200);
}

async function adminApi(path, options = {}) {
  const headers = { ...(options.headers || {}), "X-Admin-Token": token };
  if (options.body) headers["Content-Type"] = "application/json";

  const response = await fetch(path, { ...options, headers });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }

  if (!response.ok) {
    const error = new Error(
      payload.message || payload.error || `Request failed (${response.status})`,
    );
    error.status = response.status;
    throw error;
  }
  return payload;
}

function showLogin(message = "") {
  document.getElementById("loginView").classList.remove("hidden");
  document.getElementById("dashboardView").classList.add("hidden");
  document.getElementById("logoutBtn").classList.add("hidden");
  document.getElementById("loginError").textContent = message;
}

function showDashboard() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("dashboardView").classList.remove("hidden");
  document.getElementById("logoutBtn").classList.remove("hidden");
  document.getElementById("loginError").textContent = "";
}

function renderOverview() {
  if (!overview) return;
  const stats = overview.stats ?? {};

  document.getElementById("statUsers").textContent = stats.users ?? 0;
  document.getElementById("statPendingInvestments").textContent = stats.pendingInvestments ?? 0;
  document.getElementById("statPendingDeposits").textContent = stats.pendingDeposits ?? 0;
  document.getElementById("statPendingWithdrawals").textContent = stats.pendingWithdrawals ?? 0;
  document.getElementById("statTotalBalance").textContent = money(stats.totalSimulatedBalance ?? 0);
  document.getElementById("statTotalCommitted").textContent = money(stats.totalCommitted ?? 0);

  renderInvestments();
  renderDeposits();
  renderWithdrawals();
  renderUsers();
}

function investmentActions(item) {
  if (item.status === "pending_review") {
    return `
      <button class="ghost-btn small-btn good" onclick="reviewInvestment(${item.id}, 'approve')">Approve</button>
      <button class="ghost-btn small-btn bad" onclick="reviewInvestment(${item.id}, 'reject')">Reject</button>
    `;
  }
  if (item.status === "approved") {
    return `
      <button class="ghost-btn small-btn gold" onclick="reviewInvestment(${item.id}, 'activate')">Activate</button>
      <button class="ghost-btn small-btn bad" onclick="reviewInvestment(${item.id}, 'cancel')">Cancel</button>
    `;
  }
  if (item.status === "active") {
    return `<button class="ghost-btn small-btn good" onclick="reviewInvestment(${item.id}, 'complete')">Complete</button>`;
  }
  return '<span class="muted">—</span>';
}

function renderInvestments() {
  const body = document.getElementById("investmentsBody");
  const investments = overview.investments ?? [];
  if (!investments.length) {
    body.innerHTML = '<tr><td colspan="8" class="empty">No investment records yet.</td></tr>';
    return;
  }

  body.innerHTML = investments
    .map(
      (item) => `
        <tr>
          <td>#${item.id}</td>
          <td>
            <strong>${escapeHtml(item.user.displayName)}</strong>
            <small>${item.user.username ? `@${escapeHtml(item.user.username)}` : "browser session"}</small>
          </td>
          <td>${escapeHtml(item.name)}</td>
          <td>${money(item.amount)}</td>
          <td>${money(item.expectedPayout)}</td>
          <td>${badge(item.status)}</td>
          <td>${formatDate(item.createdAt)}</td>
          <td><div class="actions">${investmentActions(item)}</div></td>
        </tr>
      `,
    )
    .join("");
}

function requestActions(kind, item) {
  if (item.status !== "pending") return '<span class="muted">—</span>';
  return `
    <button class="ghost-btn small-btn good" onclick="reviewRequest('${kind}', ${item.id}, 'approve')">Approve</button>
    <button class="ghost-btn small-btn bad" onclick="reviewRequest('${kind}', ${item.id}, 'reject')">Reject</button>
  `;
}

function renderDeposits() {
  const body = document.getElementById("depositsBody");
  const deposits = overview.deposits ?? [];
  if (!deposits.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No deposit requests yet.</td></tr>';
    return;
  }

  body.innerHTML = deposits
    .map(
      (item) => `
        <tr>
          <td>#${item.id}</td>
          <td>
            <strong>${escapeHtml(item.user.displayName)}</strong>
            <small>${item.user.username ? `@${escapeHtml(item.user.username)}` : "browser session"}</small>
          </td>
          <td>${money(item.amount)}</td>
          <td>${escapeHtml(item.methodLabel)}</td>
          <td>${badge(item.status)}</td>
          <td>${formatDate(item.createdAt)}</td>
          <td><div class="actions">${requestActions("deposits", item)}</div></td>
        </tr>
      `,
    )
    .join("");
}

function renderWithdrawals() {
  const body = document.getElementById("withdrawalsBody");
  const withdrawals = overview.withdrawals ?? [];
  if (!withdrawals.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">No withdrawal requests yet.</td></tr>';
    return;
  }

  body.innerHTML = withdrawals
    .map(
      (item) => `
        <tr>
          <td>#${item.id}</td>
          <td>
            <strong>${escapeHtml(item.user.displayName)}</strong>
            <small>${item.user.username ? `@${escapeHtml(item.user.username)}` : "browser session"}</small>
          </td>
          <td>${money(item.amount)}</td>
          <td>${badge(item.status)}</td>
          <td>${formatDate(item.createdAt)}</td>
          <td><div class="actions">${requestActions("withdrawals", item)}</div></td>
        </tr>
      `,
    )
    .join("");
}

function renderUsers() {
  const body = document.getElementById("usersBody");
  const users = overview.users ?? [];
  if (!users.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No demo users yet.</td></tr>';
    return;
  }

  body.innerHTML = users
    .map(
      (user) => `
        <tr>
          <td>#${user.id}</td>
          <td>${escapeHtml(user.displayName)}</td>
          <td>${user.username ? `@${escapeHtml(user.username)}` : "—"}</td>
          <td>${user.identityType === "telegram" ? "Telegram" : "Browser"}</td>
          <td>${money(user.balance)}</td>
          <td>${money(user.locked)}</td>
          <td>${formatDate(user.createdAt)}</td>
        </tr>
      `,
    )
    .join("");
}

async function reviewInvestment(id, action) {
  const item = (overview?.investments ?? []).find((investment) => investment.id === id);
  if (!item) return;

  let note = "";
  if (action === "reject" || action === "cancel") {
    const answer = prompt("Optional review note:", "");
    if (answer === null) return;
    note = answer;
  }

  if (action === "complete") {
    const confirmed = confirm(
      `Credit the simulated expected payout of ${money(item.expectedPayout)} to ${item.user.displayName}? This only changes demo data.`,
    );
    if (!confirmed) return;
  }

  try {
    const data = await adminApi(`/api/admin/investments/${id}/status`, {
      method: "POST",
      body: JSON.stringify({ action, note }),
    });
    overview = data;
    renderOverview();
    showToast(data.result?.message || `Investment #${id} updated.`);
  } catch (error) {
    handleAdminError(error);
  }
}

async function reviewRequest(kind, id, decision) {
  const singular = kind === "deposits" ? "deposit" : "withdrawal";
  const item = (overview?.[kind] ?? []).find((request) => request.id === id);
  if (!item) return;

  let note = "";
  if (decision === "reject") {
    const answer = prompt("Optional review note:", "");
    if (answer === null) return;
    note = answer;
  } else {
    const label = decision === "approve" ? "approved" : "rejected";
    const effect =
      kind === "deposits"
        ? `credit ${money(item.amount)} to the user's simulated balance`
        : `remove ${money(item.amount)} from the user's locked simulated balance`;
    const confirmed = confirm(
      `Mark this simulated ${singular} as ${label} and ${effect}? This only changes demo data.`,
    );
    if (!confirmed) return;
  }

  try {
    const data = await adminApi(`/api/admin/${kind}/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ decision, note }),
    });
    overview = data;
    renderOverview();
    showToast(data.result?.message || `Request #${id} updated.`);
  } catch (error) {
    handleAdminError(error);
  }
}

function handleAdminError(error) {
  if (error.status === 401) {
    token = "";
    overview = null;
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin(error.message);
    return;
  }
  showToast(error.message, true);
}

async function loadOverview() {
  if (!token) {
    showLogin();
    return;
  }

  try {
    const data = await adminApi("/api/admin/overview");
    overview = data;
    renderOverview();
    showDashboard();
  } catch (error) {
    handleAdminError(error);
  }
}

document.getElementById("loginForm")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("tokenInput");
  const value = input.value.trim();
  if (!value) {
    document.getElementById("loginError").textContent = "Enter the admin token.";
    return;
  }
  token = value;
  sessionStorage.setItem(TOKEN_KEY, token);
  document.getElementById("loginError").textContent = "";
  loadOverview();
});

document.getElementById("logoutBtn")?.addEventListener("click", () => {
  token = "";
  overview = null;
  sessionStorage.removeItem(TOKEN_KEY);
  document.getElementById("tokenInput").value = "";
  showLogin();
});

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(`tab-${tab.dataset.tab}`)?.classList.add("active");
  });
});

if (token) {
  loadOverview();
} else {
  showLogin();
}
