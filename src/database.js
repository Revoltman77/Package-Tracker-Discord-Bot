import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { logger } from "./utils/logger.js";

const DATA_DIR = config.dataDir;
if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = join(DATA_DIR, "tracker.db");

function migrateV1IfNeeded(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);

  const hasOldSchema =
    tables.includes("tracking_steps") ||
    (tables.includes("packages") &&
      !db
        .prepare("PRAGMA table_info(packages)")
        .all()
        .some((col) => col.name === "provider"));

  if (!hasOldSchema) return;

  logger.info("DB", "Ancien schéma v1 détecté — sauvegarde et migration vers v2...");
  const backupPath = join(DATA_DIR, `tracker.v1.${Date.now()}.backup.db`);
  try {
    copyFileSync(DB_PATH, backupPath);
    logger.info("DB", `Sauvegarde créée : ${backupPath}`);
  } catch (err) {
    logger.warn("DB", "Impossible de copier la sauvegarde v1", err);
  }

  let legacyActive = [];
  try {
    legacyActive = db
      .prepare("SELECT * FROM packages WHERE active = 1")
      .all();
  } catch {
    legacyActive = [];
  }

  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE IF EXISTS tracking_steps");
  db.exec("DROP TABLE IF EXISTS packages");
  db.exec("DROP TABLE IF EXISTS users");
  db.exec("PRAGMA foreign_keys = ON");

  createSchema(db);

  if (legacyActive.length > 0) {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO packages (user_id, tracking_id, carrier, carrier_label, provider, name, status, last_status)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
    `);
    for (const pkg of legacyActive) {
      insert.run(
        pkg.user_id,
        pkg.tracking_id,
        pkg.carrier || "unknown",
        pkg.carrier || "Inconnu",
        pkg.carrier === "chronopost" ? "chronopost_ws" : "laposte_ssu",
        pkg.name || null,
        pkg.last_status || null
      );
    }
    logger.info("DB", `${legacyActive.length} colis actif(s) migré(s) depuis la v1.`);
  }
}

function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      tracking_id TEXT NOT NULL,
      carrier TEXT NOT NULL,
      carrier_label TEXT,
      provider TEXT NOT NULL,
      name TEXT,
      postal_code TEXT,
      carrier_locked INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      last_status TEXT,
      last_category TEXT,
      last_step_id INTEGER DEFAULT 0,
      last_step_total INTEGER DEFAULT 5,
      last_estimated_delivery TEXT,
      last_pickup_point TEXT,
      tracking_url TEXT,
      extra_meta TEXT,
      live_channel_id TEXT,
      live_message_id TEXT,
      pickup_code TEXT,
      pickup_ready_at TEXT,
      pickup_reminders_sent TEXT,
      last_event_at TEXT,
      stale_alerted_at TEXT,
      auto_sender TEXT,
      source TEXT DEFAULT 'manual',
      consecutive_errors INTEGER DEFAULT 0,
      last_error TEXT,
      last_check TEXT,
      delivered_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      default_postal_code TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS deferred_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      package_id INTEGER NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (package_id) REFERENCES packages(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS processed_emails (
      message_key TEXT PRIMARY KEY,
      mailbox TEXT,
      subject TEXT,
      from_addr TEXT,
      found_ids TEXT,
      processed_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bot_state (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS geo_cache (
      postal_code TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tracking_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id INTEGER NOT NULL,
      event_hash TEXT NOT NULL,
      event_date TEXT,
      code TEXT,
      label TEXT NOT NULL,
      location TEXT,
      details TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (package_id) REFERENCES packages(id) ON DELETE CASCADE,
      UNIQUE(package_id, event_hash)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_packages_active_unique
      ON packages(user_id, tracking_id)
      WHERE status = 'active';

    CREATE INDEX IF NOT EXISTS idx_packages_user_status
      ON packages(user_id, status);

    CREATE INDEX IF NOT EXISTS idx_packages_status
      ON packages(status);

    CREATE INDEX IF NOT EXISTS idx_events_package
      ON tracking_events(package_id, event_date DESC, id DESC);
  `);
}

function migrateV2Columns(db) {
  const cols = db
    .prepare("PRAGMA table_info(packages)")
    .all()
    .map((c) => c.name);
  const extraColumns = [
    ["postal_code", "TEXT"],
    ["carrier_locked", "INTEGER DEFAULT 0"],
    ["live_channel_id", "TEXT"],
    ["live_message_id", "TEXT"],
    ["pickup_code", "TEXT"],
    ["pickup_ready_at", "TEXT"],
    ["pickup_reminders_sent", "TEXT"],
    ["last_event_at", "TEXT"],
    ["stale_alerted_at", "TEXT"],
    ["auto_sender", "TEXT"],
    ["source", "TEXT DEFAULT 'manual'"],
  ];

  for (const [colName, colType] of extraColumns) {
    if (!cols.includes(colName)) {
      db.exec(`ALTER TABLE packages ADD COLUMN ${colName} ${colType}`);
      logger.info("DB", `Colonne packages.${colName} ajoutée.`);
    }
  }
}

let dbInstance = null;

export function getDb(customPath = null) {
  if (dbInstance && !customPath) return dbInstance;
  const targetPath = customPath || DB_PATH;
  const db = new DatabaseSync(targetPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  if (!customPath) {
    migrateV1IfNeeded(db);
  }
  createSchema(db);
  migrateV2Columns(db);
  if (!customPath) dbInstance = db;
  return db;
}

export function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
}

export function createPackage({
  userId,
  trackingId,
  carrier,
  carrierLabel,
  provider,
  name = null,
  postalCode = null,
  carrierLocked = false,
  pickupCode = null,
  pickupReadyAt = null,
  lastEventAt = null,
  autoSender = null,
  source = "manual",
  status = "active",
  lastStatus = null,
  lastCategory = null,
  lastStepId = 0,
  lastStepTotal = 5,
  lastEstimatedDelivery = null,
  lastPickupPoint = null,
  trackingUrl = null,
  extraMeta = null,
  deliveredAt = null,
}) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO packages (
      user_id, tracking_id, carrier, carrier_label, provider, name,
      postal_code, carrier_locked, pickup_code, pickup_ready_at, last_event_at,
      auto_sender, source, status,
      last_status, last_category, last_step_id, last_step_total,
      last_estimated_delivery, last_pickup_point, tracking_url, extra_meta,
      last_check, delivered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
  `);

  const res = stmt.run(
    String(userId),
    trackingId.toUpperCase(),
    carrier,
    carrierLabel || carrier,
    provider,
    name || null,
    postalCode || null,
    carrierLocked ? 1 : 0,
    pickupCode || null,
    pickupReadyAt || null,
    lastEventAt || null,
    autoSender || null,
    source || "manual",
    status,
    lastStatus,
    lastCategory,
    lastStepId ?? 0,
    lastStepTotal ?? 5,
    lastEstimatedDelivery || null,
    lastPickupPoint || null,
    trackingUrl || null,
    extraMeta ? JSON.stringify(extraMeta) : null,
    deliveredAt || null
  );

  return getPackageById(Number(res.lastInsertRowid));
}

export function getPackageById(id) {
  return getDb().prepare("SELECT * FROM packages WHERE id = ?").get(id) || null;
}

export function findActivePackage(userId, trackingId) {
  return (
    getDb()
      .prepare(
        "SELECT * FROM packages WHERE user_id = ? AND tracking_id = ? AND status = 'active'"
      )
      .get(String(userId), trackingId.toUpperCase()) || null
  );
}

export function getActivePackagesByUser(userId) {
  return getDb()
    .prepare(
      "SELECT * FROM packages WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC, id DESC"
    )
    .all(String(userId));
}

export function getArchivedPackagesByUser(userId, limit = 15) {
  return getDb()
    .prepare(
      "SELECT * FROM packages WHERE user_id = ? AND status IN ('delivered', 'archived') ORDER BY COALESCE(delivered_at, updated_at) DESC LIMIT ?"
    )
    .all(String(userId), limit);
}

export function getAllActivePackages() {
  return getDb()
    .prepare("SELECT * FROM packages WHERE status = 'active' ORDER BY last_check ASC NULLS FIRST, id ASC")
    .all();
}

export function countAllActivePackages() {
  const row = getDb()
    .prepare("SELECT COUNT(*) as count FROM packages WHERE status = 'active'")
    .get();
  return Number(row?.count || 0);
}

export function findUserPackageByQuery(userId, query) {
  const clean = String(query || "").trim();
  if (!clean) return null;

  const db = getDb();
  const idMatch = clean.match(/^#?(\d+)$/);
  if (idMatch) {
    const byId = db
      .prepare("SELECT * FROM packages WHERE id = ? AND user_id = ?")
      .get(Number(idMatch[1]), String(userId));
    if (byId) return byId;
  }

  const upper = clean.toUpperCase();
  const exact = db
    .prepare(
      "SELECT * FROM packages WHERE user_id = ? AND tracking_id = ? ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, id DESC LIMIT 1"
    )
    .get(String(userId), upper);
  if (exact) return exact;

  return (
    db
      .prepare(
        "SELECT * FROM packages WHERE user_id = ? AND status = 'active' AND (UPPER(tracking_id) LIKE ? OR LOWER(COALESCE(name, '')) LIKE ?) ORDER BY id DESC LIMIT 1"
      )
      .get(String(userId), `%${upper}%`, `%${clean.toLowerCase()}%`) || null
  );
}

export function updatePackageState(id, patch) {
  const db = getDb();
  const fields = [];
  const values = [];

  const allowed = {
    carrier: "carrier",
    carrierLabel: "carrier_label",
    provider: "provider",
    name: "name",
    postalCode: "postal_code",
    carrierLocked: "carrier_locked",
    status: "status",
    lastStatus: "last_status",
    lastCategory: "last_category",
    lastStepId: "last_step_id",
    lastStepTotal: "last_step_total",
    lastEstimatedDelivery: "last_estimated_delivery",
    lastPickupPoint: "last_pickup_point",
    trackingUrl: "tracking_url",
    extraMeta: "extra_meta",
    liveChannelId: "live_channel_id",
    liveMessageId: "live_message_id",
    pickupCode: "pickup_code",
    pickupReadyAt: "pickup_ready_at",
    pickupRemindersSent: "pickup_reminders_sent",
    lastEventAt: "last_event_at",
    staleAlertedAt: "stale_alerted_at",
    autoSender: "auto_sender",
    consecutiveErrors: "consecutive_errors",
    lastError: "last_error",
    deliveredAt: "delivered_at",
  };

  for (const [key, col] of Object.entries(allowed)) {
    if (key in patch) {
      fields.push(`${col} = ?`);
      const val =
        (key === "extraMeta" || key === "pickupRemindersSent") &&
        patch[key] !== null &&
        typeof patch[key] === "object"
          ? JSON.stringify(patch[key])
          : patch[key];
      values.push(val);
    }
  }

  fields.push("last_check = datetime('now')");
  fields.push("updated_at = datetime('now')");
  values.push(id);

  db.prepare(`UPDATE packages SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  return getPackageById(id);
}

export function renamePackage(id, newName) {
  getDb()
    .prepare("UPDATE packages SET name = ?, updated_at = datetime('now') WHERE id = ?")
    .run(newName ? newName.trim() : null, id);
  return getPackageById(id);
}

export function savePackageLiveMessage(id, channelId, messageId) {
  if (!id || !channelId || !messageId) return null;
  getDb()
    .prepare(
      "UPDATE packages SET live_channel_id = ?, live_message_id = ?, updated_at = datetime('now') WHERE id = ?"
    )
    .run(String(channelId), String(messageId), id);
  return getPackageById(id);
}

export function archivePackage(id, status = "archived") {
  getDb()
    .prepare("UPDATE packages SET status = ?, updated_at = datetime('now') WHERE id = ?")
    .run(status, id);
  return getPackageById(id);
}

export function markPackageCollected(id) {
  const nowIso = new Date().toISOString();
  getDb()
    .prepare(
      `UPDATE packages
       SET status = 'delivered',
           last_category = 'delivered',
           last_status = 'Colis récupéré par le destinataire',
           last_step_id = last_step_total,
           delivered_at = COALESCE(delivered_at, ?),
           updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(nowIso, id);
  return getPackageById(id);
}

export function setPackagePickupCode(id, code) {
  const clean = code ? String(code).trim().slice(0, 60) : null;
  getDb()
    .prepare("UPDATE packages SET pickup_code = ?, updated_at = datetime('now') WHERE id = ?")
    .run(clean, id);
  return getPackageById(id);
}

export function markPickupReminderSent(id, dayThreshold) {
  const pkg = getPackageById(id);
  if (!pkg) return null;
  let sent = [];
  if (pkg.pickup_reminders_sent) {
    try {
      sent = JSON.parse(pkg.pickup_reminders_sent);
      if (!Array.isArray(sent)) sent = [];
    } catch {
      sent = [];
    }
  }
  if (!sent.includes(dayThreshold)) sent.push(dayThreshold);
  getDb()
    .prepare("UPDATE packages SET pickup_reminders_sent = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(sent), id);
  return getPackageById(id);
}

export function markStaleAlerted(id) {
  getDb()
    .prepare("UPDATE packages SET stale_alerted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
    .run(id);
  return getPackageById(id);
}

export function hasAnyPackageWithTrackingId(userId, trackingId) {
  const row = getDb()
    .prepare("SELECT id FROM packages WHERE user_id = ? AND tracking_id = ? LIMIT 1")
    .get(String(userId), String(trackingId).toUpperCase());
  return Boolean(row);
}

export function getAllPackagesWithTimeline(userId = null) {
  const db = getDb();
  const where = userId ? "WHERE p.user_id = ?" : "";
  const sql = `
    SELECT p.*,
      (SELECT MIN(te.event_date) FROM tracking_events te WHERE te.package_id = p.id AND te.event_date IS NOT NULL AND te.event_date != '') AS first_event_date,
      (SELECT MAX(te.event_date) FROM tracking_events te WHERE te.package_id = p.id AND te.event_date IS NOT NULL AND te.event_date != '') AS latest_event_date,
      (SELECT COUNT(*) FROM tracking_events te WHERE te.package_id = p.id) AS events_count
    FROM packages p
    ${where}
    ORDER BY p.id DESC
  `;
  return userId ? db.prepare(sql).all(String(userId)) : db.prepare(sql).all();
}

export function getDbStats() {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'active' AND last_category = 'out_for_delivery' THEN 1 ELSE 0 END) AS out_for_delivery,
        SUM(CASE WHEN status = 'active' AND last_category = 'pickup_ready' THEN 1 ELSE 0 END) AS pickup_ready,
        SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
        SUM(CASE WHEN status = 'active' AND consecutive_errors > 0 THEN 1 ELSE 0 END) AS errored
       FROM packages`
    )
    .get();
  const eventsCount = db.prepare("SELECT COUNT(*) AS count FROM tracking_events").get()?.count || 0;
  const emailsCount = db.prepare("SELECT COUNT(*) AS count FROM processed_emails").get()?.count || 0;
  const geoCacheCount = db.prepare("SELECT COUNT(*) AS count FROM geo_cache").get()?.count || 0;
  let dbSizeBytes = 0;
  try {
    dbSizeBytes = statSync(DB_PATH).size;
  } catch {
    dbSizeBytes = 0;
  }
  return {
    total: Number(counts?.total || 0),
    active: Number(counts?.active || 0),
    outForDelivery: Number(counts?.out_for_delivery || 0),
    pickupReady: Number(counts?.pickup_ready || 0),
    delivered: Number(counts?.delivered || 0),
    archived: Number(counts?.archived || 0),
    errored: Number(counts?.errored || 0),
    eventsCount: Number(eventsCount),
    emailsCount: Number(emailsCount),
    geoCacheCount: Number(geoCacheCount),
    dbSizeBytes,
  };
}

export function queueDeferredNotification(userId, packageId, summary) {
  getDb()
    .prepare("INSERT INTO deferred_notifications (user_id, package_id, summary) VALUES (?, ?, ?)")
    .run(String(userId), packageId, String(summary).slice(0, 800));
}

export function consumeDeferredNotifications() {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM deferred_notifications ORDER BY id ASC")
    .all();
  if (rows.length > 0) {
    db.prepare("DELETE FROM deferred_notifications WHERE id <= ?").run(rows[rows.length - 1].id);
  }
  return rows;
}

export function isEmailProcessed(messageKey) {
  if (!messageKey) return false;
  const row = getDb()
    .prepare("SELECT message_key FROM processed_emails WHERE message_key = ?")
    .get(String(messageKey));
  return Boolean(row);
}

export function markEmailProcessed(messageKey, { mailbox = "", subject = "", fromAddr = "", foundIds = [] } = {}) {
  if (!messageKey) return;
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO processed_emails (message_key, mailbox, subject, from_addr, found_ids, processed_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      String(messageKey),
      String(mailbox || "").slice(0, 120),
      String(subject || "").slice(0, 240),
      String(fromAddr || "").slice(0, 180),
      JSON.stringify(foundIds || [])
    );
}

export function getBotState(key) {
  const row = getDb().prepare("SELECT value FROM bot_state WHERE key = ?").get(String(key));
  return row?.value ?? null;
}

export function setBotState(key, value) {
  getDb()
    .prepare(
      `INSERT INTO bot_state (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .run(String(key), value === null || value === undefined ? null : String(value));
}

export function getGeoCache(postalCode) {
  return (
    getDb()
      .prepare("SELECT postal_code, city, lat, lon FROM geo_cache WHERE postal_code = ?")
      .get(String(postalCode)) || null
  );
}

export function setGeoCache(postalCode, city, lat, lon) {
  getDb()
    .prepare(
      `INSERT INTO geo_cache (postal_code, city, lat, lon, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(postal_code) DO UPDATE SET city = excluded.city, lat = excluded.lat, lon = excluded.lon, updated_at = datetime('now')`
    )
    .run(String(postalCode), String(city), Number(lat), Number(lon));
}

export function recordPackageError(id, errorMessage) {
  getDb()
    .prepare(
      `UPDATE packages
       SET consecutive_errors = consecutive_errors + 1,
           last_error = ?,
           last_check = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(String(errorMessage || "Erreur inconnue").slice(0, 500), id);
  return getPackageById(id);
}

export function getUserDefaultPostalCode(userId) {
  const row = getDb()
    .prepare("SELECT default_postal_code FROM user_settings WHERE user_id = ?")
    .get(String(userId));
  return row?.default_postal_code || config.defaultPostalCode || null;
}

export function setUserDefaultPostalCode(userId, postalCode) {
  const clean = postalCode ? String(postalCode).trim() : null;
  getDb()
    .prepare(`
      INSERT INTO user_settings (user_id, default_postal_code, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(user_id) DO UPDATE SET
        default_postal_code = excluded.default_postal_code,
        updated_at = datetime('now')
    `)
    .run(String(userId), clean);
  return clean;
}

export function getEvents(packageId) {
  return getDb()
    .prepare(
      "SELECT * FROM tracking_events WHERE package_id = ? ORDER BY event_date DESC, id DESC"
    )
    .all(packageId);
}

/**
 * Insère les événements manquants et retourne UNIQUEMENT ceux nouvellement insérés
 * (dans l'ordre chronologique du plus ancien nouveau vers le plus récent).
 */
export function insertNewEvents(packageId, events) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const db = getDb();

  const existingRows = db
    .prepare("SELECT event_hash FROM tracking_events WHERE package_id = ?")
    .all(packageId);
  const existingHashes = new Set(existingRows.map((r) => r.event_hash));

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO tracking_events (package_id, event_hash, event_date, code, label, location, details)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  // Trier du plus ancien au plus récent pour une insertion ordonnée
  const chronological = [...events].sort((a, b) => {
    const ta = a.date ? new Date(a.date).getTime() : 0;
    const tb = b.date ? new Date(b.date).getTime() : 0;
    return ta - tb;
  });

  const inserted = [];
  for (const evt of chronological) {
    if (!evt.hash || existingHashes.has(evt.hash)) continue;
    const detailsStr =
      Array.isArray(evt.details) && evt.details.length > 0
        ? JSON.stringify(evt.details)
        : typeof evt.details === "string" && evt.details.trim()
          ? evt.details.trim()
          : null;

    const info = stmt.run(
      packageId,
      evt.hash,
      evt.date || null,
      evt.code || null,
      evt.label || "Mise à jour",
      evt.location || null,
      detailsStr
    );

    if (info.changes > 0) {
      existingHashes.add(evt.hash);
      inserted.push(evt);
    }
  }

  return inserted;
}
