
const API = "/api";
const $ = (id) => document.getElementById(id);
const money = (n) => "Rp" + Number(n || 0).toLocaleString("id-ID");
let token = localStorage.getItem("nomere_token") || "";
let currentUser = null;

const escapeHTML = (value) =>
  String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  })[char]);

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers
  };

  const response = await fetch(API + path, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (response.status === 401) logout(false);
    throw new Error(data.error || "Terjadi kesalahan.");
  }

  return data;
}

function message(id, text, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.style.color = error ? "#ff8585" : "#35c994";
}

function showDashboard(user, balance = 0) {
  currentUser = user;
  $("authSection").classList.add("hidden");
  $("dashboardSection").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");

  $("userName").textContent = user.name || "Pelanggan";
  $("roleLabel").textContent =
    user.role === "admin" ? "ADMIN" : "PELANGGAN";
  $("balance").textContent = money(balance);

  if (user.role === "admin") {
    $("adminSection").classList.remove("hidden");
    loadAdmin();
  } else {
    $("adminSection").classList.add("hidden");
  }

  loadDeposits();
}

function showLogin() {
  $("authSection").classList.remove("hidden");
  $("dashboardSection").classList.add("hidden");
  $("logoutBtn").classList.add("hidden");
}

async function refreshAccount() {
  if (!token) {
    showLogin();
    return;
  }

  try {
    const data = await api("/me");
    showDashboard(data.user, data.balance_idr);
  } catch (error) {
    showLogin();
  }
}

async function logout(callServer = true) {
  if (callServer && token) {
    try {
      await api("/logout", { method: "POST" });
    } catch (_) {}
  }

  token = "";
  currentUser = null;
  localStorage.removeItem("nomere_token");
  showLogin();
}

$("loginTab").addEventListener("click", () => {
  $("loginForm").classList.remove("hidden");
  $("registerForm").classList.add("hidden");
  $("loginTab").classList.add("active");
  $("registerTab").classList.remove("active");
  message("authMessage", "");
});

$("registerTab").addEventListener("click", () => {
  $("registerForm").classList.remove("hidden");
  $("loginForm").classList.add("hidden");
  $("registerTab").classList.add("active");
  $("loginTab").classList.remove("active");
  message("authMessage", "");
});

$("registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);

  try {
    const data = await api("/register", {
      method: "POST",
      body: JSON.stringify({
        phone: form.get("phone"),
        password: form.get("password")
      })
    });

    message("authMessage", data.message || "Pendaftaran berhasil.");
    event.currentTarget.reset();
    $("loginTab").click();
  } catch (error) {
    message("authMessage", error.message, true);
  }
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);

  try {
    const data = await api("/login", {
      method: "POST",
      body: JSON.stringify({
        phone: form.get("phone"),
        password: form.get("password")
      })
    });

    token = data.token;
    localStorage.setItem("nomere_token", token);
    event.currentTarget.reset();
    await refreshAccount();
  } catch (error) {
    message("authMessage", error.message, true);
  }
});

$("logoutBtn").addEventListener("click", () => logout());

$("depositForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);

  try {
    const data = await api("/deposits", {
      method: "POST",
      body: JSON.stringify({
        amount: Number(form.get("amount")),
        reference: form.get("reference")
      })
    });

    message("depositMessage", data.message);
    event.currentTarget.reset();
    await loadDeposits();
  } catch (error) {
    message("depositMessage", error.message, true);
  }
});

async function loadDeposits() {
  try {
    const data = await api("/deposits");
    const rows = data.deposits || [];

    $("depositHistory").innerHTML = rows.length
      ? rows.map(item => `
        <div class="history-item">
          <strong>${money(item.amount_idr)}</strong>
          <div>Status: ${escapeHTML(item.status)}</div>
          <small>${escapeHTML(item.created_at || "")}</small>
          <div>${escapeHTML(item.payment_reference || "")}</div>
        </div>
      `).join("")
      : "Belum ada riwayat deposit.";
  } catch (error) {
    $("depositHistory").textContent = error.message;
  }
}

async function loadAdmin() {
  try {
    const data = await api("/admin/summary");
    $("totalUsers").textContent = data.total_users;
    $("pendingDeposits").textContent = data.pending_deposits;
    $("totalOrders").textContent = data.total_orders;
    $("totalWallet").textContent = money(data.total_wallet_balance);

    await loadAdminTopups();
    await loadReports();
  } catch (error) {
    $("adminTopups").textContent = error.message;
  }
}

async function loadAdminTopups() {
  const data = await api("/admin/topups");
  const rows = data.topups || [];

  $("adminTopups").innerHTML = rows.length
    ? rows.map(item => `
      <div class="history-item">
        <strong>${escapeHTML(item.name)} (${escapeHTML(item.phone)})</strong>
        <p>${money(item.amount_idr)}</p>
        <p>Status: ${escapeHTML(item.status)}</p>
        <p>${escapeHTML(item.payment_reference || "-")}</p>
        ${item.status === "pending" ? `
          <button class="btn btn-primary"
            data-topup="${Number(item.id)}"
            data-action="approve">Setujui</button>
          <button class="btn btn-outline"
            data-topup="${Number(item.id)}"
            data-action="reject">Tolak</button>
        ` : ""}
      </div>
    `).join("")
    : "Belum ada permintaan deposit.";
}

$("adminTopups").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-topup]");
  if (!button) return;

  const id = Number(button.dataset.topup);
  const action = button.dataset.action;

  if (!Number.isSafeInteger(id) || !["approve", "reject"].includes(action))
    return;

  if (!confirm(`Yakin ingin ${action === "approve" ? "menyetujui" : "menolak"} deposit ini?`))
    return;

  button.disabled = true;

  try {
    const data = await api(`/admin/topups/${id}/${action}`, {
      method: "POST"
    });
    alert(data.message || "Permintaan diproses.");
    await loadAdmin();
    await refreshAccount();
  } catch (error) {
    alert(error.message);
    button.disabled = false;
  }
});

async function loadReports() {
  const data = await api("/admin/reports");

  $("adminReports").innerHTML = `
    <div class="history-item">
      Jumlah pesanan: <strong>${Number(data.total_orders || 0)}</strong>
    </div>
    <div class="history-item">
      Total penjualan: <strong>${money(data.sales)}</strong>
    </div>
    <div class="history-item">
      Biaya supplier: <strong>${money(data.costs)}</strong>
    </div>
    <div class="history-item">
      Keuntungan tercatat: <strong>${money(data.profit)}</strong>
    </div>
  `;
}

refreshAccount();
      
