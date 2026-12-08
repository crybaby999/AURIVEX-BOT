/* AURIVEX demo frontend — talks to the local demo backend. */

const tg = window.Telegram?.WebApp;
if (tg) {
  try {
    tg.ready();
    tg.expand();
  } catch {
    // Telegram WebApp is unavailable when the page is opened in a browser.
  }
}

let state = null;
let selectedPlan = null;
let toastTimer = null;

const STATUS_META = {
  pending_review: { label: "Pending company review", cls: "status-pending" },
  approved: { label: "Approved — awaiting activation", cls: "status-approved" },
  active: { label: "Active", cls: "status-active" },
  completed: { label: "Completed", cls: "status-completed" },
  rejected: { label: "Rejected", cls: "status-rejected" },
  cancelled: { label: "Cancelled", cls: "status-cancelled" },
  pending: { label: "Pending review", cls: "status-pending" },
  saved: { label: "Saved", cls: "status-saved" },
};

function statusMeta(status) {
  return STATUS_META[status] ?? { label: String(status), cls: "status-cancelled" };
}

function badge(status) {
  const meta = statusMeta(status);
  return `<span class="status-badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

function money(value, decimals = 0) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Number(value) || 0);
}

function money2(value) {
  return money(value, 2);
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

function formatDateTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function showToast(message, isError = false) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 4200);
}

function setOnline(online) {
  const status = document.getElementById("statusBadge");
  if (!status) return;
  status.textContent = online ? "● ONLINE" : "● OFFLINE";
  status.style.color = online ? "" : "var(--red)";
  status.style.borderColor = online ? "" : "rgba(255,107,107,.3)";
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const initData = window.Telegram?.WebApp?.initData;
  if (initData) headers["X-Telegram-Init-Data"] = initData;

  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });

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

function setEmpty(id, html) {
  const element = document.getElementById(id);
  if (element) element.innerHTML = html;
}

function renderLoading() {
  const status = document.getElementById("statusBadge");
  status.textContent = "● CONNECTING";
  status.style.color = "var(--gold-2)";
  status.style.borderColor = "rgba(214,173,85,.3)";

  const loading = '<div class="empty">Loading demo data…</div>';
  ["dashboardPlans", "allPlans", "recentActivity", "investmentList", "savedList", "depositList", "withdrawalList"].forEach(
    (id) => setEmpty(id, loading),
  );

  ["balanceValue", "lockedValue", "withdrawAvailable"].forEach((id) => {
    const element = document.getElementById(id);
    if (element) element.textContent = "—";
  });
}

function renderOffline(error) {
  const message = `
    <div class="empty">
      Could not reach the demo backend.<br>
      <small>${escapeHtml(error?.message || "Network error")}</small>
      <button class="primary-btn" onclick="boot()">Retry</button>
    </div>
  `;
  ["dashboardPlans", "allPlans", "recentActivity", "investmentList", "savedList", "depositList", "withdrawalList"].forEach(
    (id) => setEmpty(id, message),
  );
  document.getElementById("userName").textContent = "Demo Visitor";
}

async function boot() {
  renderLoading();
  try {
    const data = await api("/api/state");
    setOnline(true);
    applyState(data);
  } catch (error) {
    renderOffline(error);
    showToast(`Demo backend unavailable: ${error.message}`, true);
  }
}

function applyState(nextState) {
  state = nextState;
  renderAll();
}

function renderAll() {
  if (!state) return;
  renderHeader();
  renderBalance();
  renderSummary();
  renderPlans();
  renderActivity();
  renderPortfolio();
  renderWallet();
  renderProfile();
}

function renderHeader() {
  document.getElementById("userName").textContent =
    state.user?.displayName || "Demo Visitor";
}

function renderBalance() {
  document.getElementById("balanceValue").textContent = money2(state.account?.balance ?? 0);
  document.getElementById("lockedValue").textContent = money2(state.account?.locked ?? 0);
  document.getElementById("withdrawAvailable").textContent = money2(state.account?.balance ?? 0);
}

function renderSummary() {
  const summary = state.summary ?? {};
  document.getElementById("savedCount").textContent = summary.savedCount ?? 0;
  document.getElementById("investmentCount").textContent = summary.investmentCount ?? 0;
  document.getElementById("pendingReviewCount").textContent = summary.pendingReviews ?? 0;
  document.getElementById("totalCommitted").textContent = money2(summary.totalCommitted ?? 0);
  document.getElementById("activeInvestments").textContent = summary.activeInvestments ?? 0;
  document.getElementById("portfolioPendingReviews").textContent = summary.pendingReviews ?? 0;
  document.getElementById("completedInvestments").textContent = summary.completedInvestments ?? 0;
}

function planCard(plan) {
  return `
    <div class="plan">
      <h4>${escapeHtml(plan.name)} Package</h4>
      <div class="caption">Proposed investment</div>
      <div class="amount">${money(plan.amount)}</div>
      <div class="caption">Proposed payout</div>
      <div class="payout">${money(plan.payout)}</div>
      <div class="roi">${Number(plan.roi).toLocaleString("en-US")}% proposed ROI</div>
      <div class="pending">Company-provided · pending verification</div>
      <button onclick="viewProposal(${plan.id})">View proposal</button>
    </div>
  `;
}

function renderPlans() {
  const plans = state.plans ?? [];
  if (!plans.length) {
    setEmpty("dashboardPlans", '<div class="empty">No packages available.</div>');
    setEmpty("allPlans", '<div class="empty">No packages available.</div>');
    return;
  }

  const html = plans.map(planCard).join("");
  document.getElementById("dashboardPlans").innerHTML = html;
  document.getElementById("allPlans").innerHTML = html;
}

function viewProposal(planId) {
  if (!state) return;
  selectedPlan = (state.plans ?? []).find((plan) => plan.id === planId) ?? null;
  if (!selectedPlan) return;

  document.getElementById("modalTitle").textContent = `${selectedPlan.name} Package`;
  document.getElementById("modalDetails").innerHTML = `
    <p>Proposed investment: <strong>${money(selectedPlan.amount)}</strong></p>
    <p>Proposed payout: <strong>${money(selectedPlan.payout)}</strong></p>
    <p>Submitted ROI: <strong>${Number(selectedPlan.roi).toLocaleString("en-US")}%</strong></p>
    <p>Verification: <strong>Pending independent review</strong></p>
    <p>
      These figures are company-provided and unverified. This demo does not accept
      deposits, promise payment, or move real funds. Starting the package creates a
      simulated record and deducts the amount from your simulated balance.
    </p>
  `;
  document.getElementById("proposalModal").classList.add("open");
}

function closeModal() {
  document.getElementById("proposalModal").classList.remove("open");
}

function renderActivity() {
  const activity = state.activity ?? [];
  if (!activity.length) {
    setEmpty(
      "recentActivity",
      '<div class="empty">No activity yet. Save a proposal or start a simulated investment.</div>',
    );
    return;
  }

  document.getElementById("recentActivity").innerHTML = activity
    .map(
      (item) => `
        <div class="activity-item">
          <div>
            <strong>${escapeHtml(item.title)}</strong>
            <small>${formatDateTime(item.createdAt)}</small>
          </div>
          <div style="text-align:right">
            ${badge(item.status)}
            <div class="amount" style="margin-top:6px">${money2(item.amount ?? 0)}</div>
          </div>
        </div>
      `,
    )
    .join("");
}

function renderPortfolio() {
  const investments = state.investments ?? [];
  const saved = state.proposals ?? [];

  document.getElementById("savedPlansLabel").textContent = `${saved.length} saved`;

  if (!investments.length) {
    setEmpty(
      "investmentList",
      '<div class="empty">No simulated investments yet. Open a package and create one to see the review timeline.</div>',
    );
  } else {
    document.getElementById("investmentList").innerHTML = investments
      .map((investment) => {
        const events = investment.events ?? [];
        const timeline = events.length
          ? events
              .map(
                (event) => `
                  <div class="timeline-item">
                    <strong>${escapeHtml(statusMeta(event.status).label)}</strong>
                    <small>${formatDateTime(event.createdAt)}</small>
                    ${event.note ? `<p>${escapeHtml(event.note)}</p>` : ""}
                  </div>
                `,
              )
              .join("")
          : '<div class="timeline-item"><strong>Record created</strong></div>';

        return `
          <div class="record">
            <div class="record-head">
              <div>
                <strong>${escapeHtml(investment.name)} Package</strong>
                <small>Created ${formatDateTime(investment.createdAt)}</small>
              </div>
              ${badge(investment.status)}
            </div>
            <div class="record-grid">
              <div><small>Committed</small><strong>${money2(investment.amount)}</strong></div>
              <div><small>Expected payout</small><strong>${money2(investment.expectedPayout)}</strong></div>
              <div><small>Proposed ROI</small><strong>${Number(investment.roi).toLocaleString("en-US")}%</strong></div>
            </div>
            ${investment.reviewNote ? `<p class="muted">Review note: ${escapeHtml(investment.reviewNote)}</p>` : ""}
            <div class="timeline">${timeline}</div>
          </div>
        `;
      })
      .join("");
  }

  if (!saved.length) {
    setEmpty(
      "savedList",
      '<div class="empty">No saved proposals yet. Open a package and save it to your watchlist.</div>',
    );
  } else {
    document.getElementById("savedList").innerHTML = saved
      .map(
        (item) => `
          <div class="record">
            <div class="record-head">
              <div>
                <strong>${escapeHtml(item.name)} Package</strong>
                <small>Saved ${formatDate(item.createdAt)}</small>
              </div>
              ${badge("saved")}
            </div>
            <div class="record-grid">
              <div><small>Proposed amount</small><strong>${money2(item.amount)}</strong></div>
              <div><small>Proposed payout</small><strong>${money2(item.payout)}</strong></div>
              <div><small>Proposed ROI</small><strong>${Number(item.roi).toLocaleString("en-US")}%</strong></div>
            </div>
            <div class="record-actions">
              <button class="danger-btn small-btn" onclick="removeProposal(${item.id})">Remove</button>
            </div>
          </div>
        `,
      )
      .join("");
  }
}

function requestRow(item, kind) {
  const method = kind === "deposit" ? ` · ${escapeHtml(item.methodLabel)}` : "";
  const note = item.note
    ? `<small>Review note: ${escapeHtml(item.note)}</small>`
    : "";
  return `
    <div class="request-row">
      <div>
        <strong>${money2(item.amount)}${method}</strong>
        <small>Requested ${formatDateTime(item.createdAt)}</small>
        ${note}
      </div>
      ${badge(item.status)}
    </div>
  `;
}

function renderWallet() {
  const deposits = state.deposits ?? [];
  const withdrawals = state.withdrawals ?? [];

  if (!deposits.length) {
    setEmpty(
      "depositList",
      '<div class="empty">No simulated deposit requests yet.</div>',
    );
  } else {
    document.getElementById("depositList").innerHTML = deposits
      .map((item) => requestRow(item, "deposit"))
      .join("");
  }

  if (!withdrawals.length) {
    setEmpty(
      "withdrawalList",
      '<div class="empty">No simulated withdrawal requests yet.</div>',
    );
  } else {
    document.getElementById("withdrawalList").innerHTML = withdrawals
      .map((item) => requestRow(item, "withdrawal"))
      .join("");
  }
}

function renderProfile() {
  const user = state.user ?? {};
  const identity = state.identity ?? {};
  document.getElementById("displayNameInput").value = user.displayName || "";
  document.getElementById("identityType").textContent =
    identity.type === "telegram" ? "· Telegram-linked" : "· Browser session";
  document.getElementById("memberSince").textContent = formatDate(user.createdAt);
  document.getElementById("accountActivity").textContent =
    identity.label || "Server-side demo session";
}

async function withBusy(buttonId, busyText, task) {
  const button = document.getElementById(buttonId);
  if (!button) return task();
  const original = button.textContent;
  button.disabled = true;
  button.textContent = busyText;
  try {
    await task();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function saveProposal() {
  if (!selectedPlan || !state) return;

  await withBusy("saveProposalBtn", "Saving…", async () => {
    try {
      const data = await api("/api/proposals", {
        method: "POST",
        body: JSON.stringify({ planId: selectedPlan.id }),
      });
      applyState(data);
      closeModal();
      showToast(data.result?.message || "Proposal saved.");
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

async function createInvestment() {
  if (!selectedPlan || !state) return;

  const confirmed = confirm(
    `Create a simulated ${selectedPlan.name} investment for ${money(selectedPlan.amount)}?\n\n` +
      "This deducts the amount from your simulated balance and creates a pending " +
      "company-review record. No real funds move.",
  );
  if (!confirmed) return;

  await withBusy("investBtn", "Creating…", async () => {
    try {
      const data = await api("/api/investments", {
        method: "POST",
        body: JSON.stringify({ planId: selectedPlan.id }),
      });
      applyState(data);
      closeModal();
      showToast(data.result?.message || "Simulated investment created.");
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

async function removeProposal(proposalId) {
  if (!confirm("Remove this saved proposal from your demo watchlist?")) return;
  try {
    const data = await api(`/api/proposals/${proposalId}`, { method: "DELETE" });
    applyState(data);
    showToast(data.result?.message || "Proposal removed.");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function clearProposals() {
  if (!state || !(state.proposals ?? []).length) {
    showToast("There are no saved proposals to clear.");
    return;
  }
  if (!confirm("Clear all saved demo proposals?")) return;

  try {
    const data = await api("/api/proposals", { method: "DELETE" });
    applyState(data);
    showToast(data.result?.message || "Saved proposals cleared.");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function createDeposit(event) {
  event.preventDefault();
  const form = event.target;
  const amountInput = document.getElementById("depositAmount");
  const methodInput = document.getElementById("depositMethod");
  const amount = Number(amountInput.value);

  if (!Number.isFinite(amount) || amount <= 0) {
    showToast("Enter a deposit amount greater than zero.", true);
    return;
  }

  const button = form.querySelector('button[type="submit"]');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Submitting…";

  try {
    const data = await api("/api/deposits", {
      method: "POST",
      body: JSON.stringify({ amount, method: methodInput.value }),
    });
    form.reset();
    applyState(data);
    showToast(data.result?.message || "Simulated deposit request submitted.");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function createWithdrawal(event) {
  event.preventDefault();
  const form = event.target;
  const amountInput = document.getElementById("withdrawalAmount");
  const amount = Number(amountInput.value);

  if (!Number.isFinite(amount) || amount <= 0) {
    showToast("Enter a withdrawal amount greater than zero.", true);
    return;
  }

  const button = form.querySelector('button[type="submit"]');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Submitting…";

  try {
    const data = await api("/api/withdrawals", {
      method: "POST",
      body: JSON.stringify({ amount }),
    });
    form.reset();
    applyState(data);
    showToast(data.result?.message || "Simulated withdrawal request submitted.");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function updateProfile(event) {
  event.preventDefault();
  const input = document.getElementById("displayNameInput");
  const displayName = input.value.trim();

  if (!displayName || displayName.length > 40) {
    showToast("Display name must be 1–40 characters.", true);
    return;
  }

  const button = event.target.querySelector('button[type="submit"]');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Saving…";

  try {
    const data = await api("/api/me", {
      method: "PATCH",
      body: JSON.stringify({ displayName }),
    });
    applyState(data);
    showToast(data.result?.message || "Profile updated.");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function showPage(page, button) {
  document.querySelectorAll(".page").forEach((section) => {
    section.classList.toggle("active", section.id === page);
  });
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.page === page);
  });
  window.scrollTo(0, 0);
}

document.getElementById("depositForm")?.addEventListener("submit", createDeposit);
document.getElementById("withdrawalForm")?.addEventListener("submit", createWithdrawal);
document.getElementById("profileForm")?.addEventListener("submit", updateProfile);

document.getElementById("proposalModal")?.addEventListener("click", (event) => {
  if (event.target.id === "proposalModal") closeModal();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModal();
});

boot();
