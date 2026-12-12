
const encoder = new TextEncoder();

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

const hash = async (value) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );
  return [...new Uint8Array(digest)]
    .map(x => x.toString(16).padStart(2, "0"))
    .join("");
};

const passwordHash = async (password, salt) => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    salt: encoder.encode(salt),
    iterations: 210000,
    hash: "SHA-256"
  }, key, 256);
  return [...new Uint8Array(bits)]
    .map(x => x.toString(16).padStart(2, "0"))
    .join("");
};

const makePassword = async (password) => {
  const salt = crypto.randomUUID();
  return `${salt}:${await passwordHash(password, salt)}`;
};

const verifyPassword = async (password, stored) => {
  const [salt, expected] = String(stored || "").split(":");
  if (!salt || !expected) return false;
  return (await passwordHash(password, salt)) === expected;
};

const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
};

const getUser = async (request, env) => {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const tokenHash = await hash(token);
  const session = await env.DB.prepare(`
    SELECT users.id, users.name, users.phone, users.role, users.status
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
      AND sessions.expires_at > datetime('now')
      AND users.status = 'active'
  `).bind(tokenHash).first();
  return session || null;
};

const requireAdmin = async (request, env) => {
  const user = await getUser(request, env);
  return user?.role === "admin" ? user : null;
};

const handle = async (request, env) => {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && path === "/api/health") {
    return json({
      status: "ok",
      service: "NOMERE HUB ID",
      database: "connected",
      supplier_connected: false,
      live_orders: false
    });
  }

  if (method === "POST" && path === "/api/register") {
    const body = await request.json();
    const phone = String(body.phone || "").trim();
    const password = String(body.password || "");

    if (!/^08[0-9]{8,11}$/.test(phone))
      return json({ error: "Nomor HP tidak valid." }, 400);
    if (password.length < 8)
      return json({ error: "Password minimal 8 karakter." }, 400);

    const exists = await env.DB.prepare(
      "SELECT id FROM users WHERE phone = ?"
    ).bind(phone).first();

    if (exists) return json({ error: "Nomor HP sudah terdaftar." }, 409);

    const saved = await makePassword(password);
    const result = await env.DB.prepare(`
      INSERT INTO users (name, phone, password_hash)
      VALUES ('Pelanggan', ?, ?)
    `).bind(phone, saved).run();

    return json({
      success: true,
      user_id: result.meta.last_row_id,
      message: "Pendaftaran berhasil. Silakan login."
    }, 201);
  }

  if (method === "POST" && path === "/api/login") {
    const body = await request.json();
    const phone = String(body.phone || "").trim();
    const password = String(body.password || "");

    const user = await env.DB.prepare(`
      SELECT id, name, phone, password_hash, role, status
      FROM users WHERE phone = ?
    `).bind(phone).first();

    if (!user || user.status !== "active" ||
        !(await verifyPassword(password, user.password_hash))) {
      return json({ error: "Nomor HP atau password salah." }, 401);
    }

    const token = randomToken();
    await env.DB.prepare(`
      INSERT INTO sessions (user_id, token_hash, expires_at)
      VALUES (?, ?, datetime('now', '+7 days'))
    `).bind(user.id, await hash(token)).run();

    return json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        role: user.role
      }
    });
  }

  if (method === "POST" && path === "/api/logout") {
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    if (token) {
      await env.DB.prepare(
        "DELETE FROM sessions WHERE token_hash = ?"
      ).bind(await hash(token)).run();
    }
    return json({ success: true });
  }

  if (method === "GET" && path === "/api/me") {
    const user = await getUser(request, env);
    if (!user) return json({ error: "Silakan login." }, 401);

    const wallet = await env.DB.prepare(
      "SELECT balance_idr FROM wallets WHERE user_id = ?"
    ).bind(user.id).first();

    return json({
      user,
      balance_idr: wallet?.balance_idr || 0
    });
  }

  if (method === "POST" && path === "/api/deposits") {
    const user = await getUser(request, env);
    if (!user) return json({ error: "Silakan login." }, 401);

    const body = await request.json();
    const amount = Number(body.amount);
    const reference = String(body.reference || "").trim();

    if (!Number.isSafeInteger(amount) || amount < 10000 || amount > 10000000)
      return json({ error: "Nominal deposit tidak valid." }, 400);

    if (reference.length > 150)
      return json({ error: "Keterangan terlalu panjang." }, 400);

    const result = await env.DB.prepare(`
      INSERT INTO topups (user_id, amount_idr, payment_method, payment_reference)
      VALUES (?, ?, 'manual', ?)
    `).bind(user.id, amount, reference).run();

    return json({
      success: true,
      topup_id: result.meta.last_row_id,
      message: "Permintaan deposit menunggu pemeriksaan admin."
    }, 201);
  }

  if (method === "GET" && path === "/api/deposits") {
    const user = await getUser(request, env);
    if (!user) return json({ error: "Silakan login." }, 401);

    const rows = await env.DB.prepare(`
      SELECT id, amount_idr, payment_method, payment_reference,
             status, admin_note, created_at
      FROM topups WHERE user_id = ?
      ORDER BY id DESC LIMIT 50
    `).bind(user.id).all();

    return json({ deposits: rows.results });
  }
if (method === "POST" && path === "/api/admin/bootstrap") {
  if (!env.ADMIN_BOOTSTRAP_KEY) {
    return json({ error: "Kunci bootstrap belum dipasang." }, 503);
  }

  const suppliedKey = request.headers.get("x-admin-bootstrap-key");
  if (suppliedKey !== env.ADMIN_BOOTSTRAP_KEY) {
    return json({ error: "Kunci bootstrap salah." }, 403);
  }

  const body = await request.json();
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const password = String(body.password || "");

  if (!name || name.length > 80)
    return json({ error: "Nama admin tidak valid." }, 400);

  if (!/^08[0-9]{8,11}$/.test(phone))
    return json({ error: "Nomor HP tidak valid." }, 400);

  if (password.length < 14)
    return json({ error: "Password admin minimal 14 karakter." }, 400);

  const saved = await makePassword(password);

  const result = await env.DB.prepare(`
    INSERT INTO users (name, phone, password_hash, role)
    SELECT ?, ?, ?, 'admin'
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
      AND NOT EXISTS (SELECT 1 FROM users WHERE phone = ?)
  `).bind(name, phone, saved, phone).run();

  if (result.meta.changes !== 1) {
    return json({
      error: "Admin sudah ada atau nomor HP sudah digunakan."
    }, 409);
  }

  return json({
    success: true,
    message: "Admin pertama berhasil dibuat."
  }, 201);
}
  if (path.startsWith("/api/admin/")) {
    const admin = await requireAdmin(request, env);
    if (!admin) return json({ error: "Akses admin ditolak." }, 403);

    if (method === "GET" && path === "/api/admin/summary") {
      const [users, deposits, wallet, orders] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM users").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM topups WHERE status='pending'").first(),
        env.DB.prepare("SELECT COALESCE(SUM(balance_idr),0) AS total FROM wallets").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM orders").first()
      ]);

      return json({
        total_users: users.total,
        pending_deposits: deposits.total,
        total_wallet_balance: wallet.total,
        total_orders: orders.total,
        supplier_connected: false
      });
    }

    if (method === "GET" && path === "/api/admin/topups") {
      const rows = await env.DB.prepare(`
        SELECT topups.*, users.phone, users.name
        FROM topups JOIN users ON users.id = topups.user_id
        ORDER BY topups.id DESC LIMIT 100
      `).all();
      return json({ topups: rows.results });
    }

    const approval = path.match(/^\/api\/admin\/topups\/([0-9]+)\/(approve|reject)$/);
    if (method === "POST" && approval) {
      const id = Number(approval[1]);
      const action = approval[2];
      const topup = await env.DB.prepare(
        "SELECT * FROM topups WHERE id = ? AND status = 'pending'"
      ).bind(id).first();

      if (!topup) return json({ error: "Deposit tidak ditemukan atau sudah diproses." }, 404);

      const note = action === "approve" ? "Deposit disetujui" : "Deposit ditolak";

      if (action === "approve") {
        await env.DB.batch([
          env.DB.prepare(`
            UPDATE topups SET status='approved',
              reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP
            WHERE id=? AND status='pending'
          `).bind(admin.id, id),
          env.DB.prepare(`
            INSERT INTO ledger
              (user_id, entry_type, direction, amount_idr,
               reference_type, reference_id, description)
            SELECT ?, 'topup', 'credit', ?, 'topup', ?, ?
            WHERE changes() = 1
          `).bind(topup.user_id, topup.amount_idr, id, note),
          env.DB.prepare(`
            UPDATE wallets SET balance_idr = balance_idr + ?
            WHERE user_id = ?
              AND EXISTS (
                SELECT 1 FROM ledger
                WHERE reference_type='topup' AND reference_id=?
              )
              AND changes() = 1
          `).bind(topup.amount_idr, topup.user_id, id),
          env.DB.prepare(`
            INSERT INTO admin_audit_logs
              (admin_user_id, action, target_type, target_id, details)
            VALUES (?, 'approve_topup', 'topup', ?, ?)
          `).bind(admin.id, id, note)
        ]);
      } else {
        await env.DB.batch([
          env.DB.prepare(`
            UPDATE topups SET status='rejected', admin_note=?,
              reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP
            WHERE id=? AND status='pending'
          `).bind(note, admin.id, id),
          env.DB.prepare(`
            INSERT INTO admin_audit_logs
              (admin_user_id, action, target_type, target_id, details)
            VALUES (?, 'reject_topup', 'topup', ?, ?)
          `).bind(admin.id, id, note)
        ]);
      }

      return json({ success: true, message: note });
    }

    if (method === "GET" && path === "/api/admin/suppliers") {
      const rows = await env.DB.prepare(
        "SELECT id, name, api_base_url, status, notes FROM suppliers ORDER BY id DESC"
      ).all();
      return json({ suppliers: rows.results });
    }

    if (method === "GET" && path === "/api/admin/reports") {
      const rows = await env.DB.prepare(`
        SELECT COUNT(*) AS total_orders,
          COALESCE(SUM(customer_price_idr),0) AS sales,
          COALESCE(SUM(supplier_cost_idr),0) AS costs,
          COALESCE(SUM(profit_idr),0) AS profit
        FROM orders
      `).first();
      return json(rows);
    }

    return json({ error: "Endpoint admin tidak ditemukan." }, 404);
  }

  return json({ error: "Endpoint tidak ditemukan." }, 404);
};

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization"
        }
      });
    }

    try {
      const response = await handle(request, env);
      const headers = new Headers(response.headers);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      return new Response(response.body, {
        status: response.status,
        headers
      });
    } catch (error) {
      console.error("NOMERE HUB ID error:", error);
      return json({ error: "Terjadi kesalahan server." }, 500);
    }
  }
};
    
