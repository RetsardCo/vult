/**
 * Real-Browser (Headless Microsoft Edge / Chromium WebView2 Engine) E2E,
 * Security, Bug-Regression, and 400x620 (376x572 body) Layout Validation Suite
 * for Vult V1 Custom Categories & Entry Organization.
 *
 * Uses zero external dependencies (Node built-in http, WebSocket, fetch, child_process).
 */

import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcDir = path.join(repoRoot, "src");

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

function findBrowserExecutable() {
  for (const p of EDGE_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chromium/Edge executable found for real-browser validation");
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      const relPath = cleanUrl === "/" ? "index.html" : cleanUrl.replace(/^\/+/, "");
      const fullPath = path.resolve(rootDir, relPath);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function launchEdgeCdp(browserPath, userDataDir) {
  const proc = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--window-size=400,620",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank"
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for Edge DevTools endpoint. Stderr: ${stderrBuf}`));
    }, 15000);

    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timeout);
        resolve(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Edge exited prematurely with code ${code}. Stderr: ${stderrBuf}`));
    });
  });

  // Fetch page target WebSocket URL
  const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  const targets = await (await fetch(`${httpBase}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error("Could not find page target WebSocket URL");
  }

  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });

    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method && this.eventHandlers.has(msg.method)) {
        for (const fn of this.eventHandlers.get(msg.method)) {
          fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expr) {
    const res = await this.send("Runtime.evaluate", {
      expression: `(async () => { ${expr} })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime evaluation error";
      throw new Error(`Browser eval failed: ${text}`);
    }
    return res.result?.value;
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

// Synthetic Tauri IPC mock injected before page scripts load.
// Mirrors Rust backend contract & validation rules faithfully for frontend E2E tests.
const MOCK_TAURI_INIT_SCRIPT = `
(() => {
  const VALID_TYPES = [
    "login","api_key","seed_phrase","recovery_code","product_key",
    "secure_note","ssh_key","wifi_password","payment_card","custom"
  ];
  const ALLOWED_ICONS = [
    "folder","briefcase","book","user","users","globe","code","terminal",
    "server","cloud","shield","lock","key","credit-card","home",
    "smartphone","wifi","star","tag","archive"
  ];
  const RESERVED = ["all", "all entries", "uncategorized"];

  let unlocked = false;
  let idSeq = 1;
  const nowIso = () => new Date().toISOString();

  const db = {
    settings: {
      auth_mode: "password_only",
      pin_hash: null,
      pin_length: null,
      windows_hello_enabled: false,
      auto_lock_minutes: 5,
      clipboard_clear_seconds: 30,
      privacy_auto_enable_on_blur: false,
      privacy_start_enabled: false,
      tray_enabled: false,
      tray_close_to_tray: false,
      tray_start_minimized: false
    },
    custom_categories: [],
    entries: [
      {
        id: "seed-login-1",
        category: "login",
        title: "GitHub Corp",
        fields: {
          username: "dev_alice",
          email: "alice@example.test",
          password: 'P@ss"word<script>window.__xss=99</script>&1',
          url: "https://github.com",
          unknown_vendor_meta: { keep: 123, nested: "preserved" }
        },
        notes: "Initial note",
        tags: ["dev"],
        favorite: true,
        custom_category_id: null,
        created_at: "2026-01-01T00:00:00Z",
        modified_at: "2026-01-01T00:00:00Z",
        accessed_at: "2026-01-01T00:00:00Z",
        extra_top_flag: "keep-top"
      },
      {
        id: "seed-login-2",
        category: "login",
        title: "Supabase Dashboard",
        fields: { username: "ops", password: "supa-password-2" },
        notes: null,
        tags: ["cloud"],
        favorite: false,
        custom_category_id: null,
        created_at: "2026-01-02T00:00:00Z",
        modified_at: "2026-01-02T00:00:00Z",
        accessed_at: "2026-01-02T00:00:00Z"
      },
      {
        id: "seed-recovery-1",
        category: "recovery_code",
        title: "Discord 2FA Backup",
        fields: {
          service: "Discord",
          code_type: "Discord Backup Codes",
          codes: [
            { code: "2dj4-xbtz", used: true },
            { code: "bbv0-2h6e", used: false }
          ],
          unknown_recovery_tag: "do-not-drop"
        },
        notes: "Keep offline",
        tags: ["2fa"],
        favorite: false,
        custom_category_id: null,
        created_at: "2026-01-03T00:00:00Z",
        modified_at: "2026-01-03T00:00:00Z",
        accessed_at: "2026-01-03T00:00:00Z"
      }
    ]
  };

  function validateName(raw) {
    if (typeof raw !== "string") throw "Category name cannot be empty";
    if (/[\\u0000-\\u001F\\u007F-\\u009F]/.test(raw)) throw "Category name cannot contain control characters";
    if (/[\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]/.test(raw)) throw "Category name cannot contain bidirectional control characters";
    const norm = raw.trim().replace(/\\s+/g, " ");
    const len = Array.from(norm).length;
    if (len < 1) throw "Category name cannot be empty";
    if (len > 50) throw "Category name must be 50 characters or fewer";
    if (RESERVED.includes(norm.toLowerCase())) throw "'" + norm + "' is a reserved system view name";
    return norm;
  }

  function validateIcon(icon) {
    if (icon === null || icon === undefined) return "folder";
    const t = String(icon).trim();
    if (!ALLOWED_ICONS.includes(t)) throw "Invalid category icon identifier";
    return t;
  }

  function requireUnlocked() {
    if (!unlocked) throw "Vault is locked";
  }

  window.__MOCK_DB__ = db;
  window.__MOCK_FLAGS__ = { failOverview: false, delayGetEntryMs: 0, delayGetEntriesMs: 0 };

  window.__TAURI__ = {
    core: {
      async invoke(cmd, args = {}) {
        switch (cmd) {
          case "check_vault_exists":
            return true;
          case "setup_vault": {
            unlocked = true;
            db.settings.auth_mode = args.authMode;
            db.settings.pin_length = args.authMode === "password_only" ? null : (args.pin ? args.pin.length : 4);
            return true;
          }
          case "get_auth_settings":
            return structuredClone(db.settings);
          case "update_auth_settings": {
            requireUnlocked();
            db.settings = structuredClone(args.settings);
            return null;
          }
          case "get_tray_status":
            return {
              enabled: !!db.settings.tray_enabled,
              close_to_tray: !!db.settings.tray_close_to_tray,
              start_minimized: !!db.settings.tray_start_minimized,
              tray_active: !!db.settings.tray_enabled,
              tooltip: "Vult",
              menu_labels: db.settings.tray_enabled ? ["Open Vult", "Lock Vault", "Show/Hide Vult", "Exit Vult"] : []
            };
          case "set_entry_hide_from_recent": {
            requireUnlocked();
            const target = db.entries.find(e => e.id === args.id);
            if (!target) throw "Entry not found";
            target.hide_from_recent = !!args.hideFromRecent;
            target.modified_at = nowIso();
            return null;
          }
          case "unlock_vault":
            unlocked = true;
            return true;
          case "lock_vault":
            unlocked = false;
            return null;
          case "copy_to_clipboard":
            return null;
          case "get_entries": {
            if (window.__MOCK_FLAGS__.delayGetEntriesMs > 0) {
              await new Promise(r => setTimeout(r, window.__MOCK_FLAGS__.delayGetEntriesMs));
            }
            requireUnlocked();
            const cat = args.category ? args.category.toLowerCase() : null;
            return structuredClone(
              cat ? db.entries.filter(e => e.category.toLowerCase() === cat) : db.entries
            );
          }
          case "get_entry": {
            const snap = db.entries.find(e => e.id === args.id);
            if (window.__MOCK_FLAGS__.delayGetEntryMs > 0) {
              await new Promise(r => setTimeout(r, window.__MOCK_FLAGS__.delayGetEntryMs));
              // Return pre-lock snapshot to test in-flight IPC resolution arriving right after lockVault()
              if (snap) return structuredClone(snap);
            }
            requireUnlocked();
            if (!snap) throw "Entry not found";
            return structuredClone(snap);
          }
          case "add_entry": {
            requireUnlocked();
            const entry = structuredClone(args.entry);
            if (!entry.title || !entry.title.trim()) throw "Entry title cannot be empty";
            entry.id = entry.id || ("entry-" + (idSeq++));
            const t = nowIso();
            entry.created_at = t;
            entry.modified_at = t;
            entry.accessed_at = t;
            db.entries.unshift(entry);
            return entry.id;
          }
          case "update_entry": {
            requireUnlocked();
            const incoming = structuredClone(args.entry);
            const idx = db.entries.findIndex(e => e.id === incoming.id);
            if (idx === -1) throw "Entry to update not found";
            db.entries[idx] = {
              ...db.entries[idx],
              ...incoming,
              modified_at: nowIso()
            };
            return null;
          }
          case "delete_entry": {
            requireUnlocked();
            db.entries = db.entries.filter(e => e.id !== args.id);
            return null;
          }
          case "get_entry_type_overview": {
            requireUnlocked();
            if (window.__MOCK_FLAGS__.failOverview) throw "Simulated transient IPC error";
            const et = String(args.entryType || "").toLowerCase();
            if (!VALID_TYPES.includes(et)) throw "Invalid entry type";
            const cats = db.custom_categories
              .filter(c => c.entry_type === et)
              .sort((a, b) => a.sort_order - b.sort_order);
            const validIds = new Set(cats.map(c => c.id));
            const counts = Object.create(null);
            let total = 0;
            let uncat = 0;
            for (const e of db.entries) {
              if (e.category !== et) continue;
              total++;
              if (e.custom_category_id && validIds.has(e.custom_category_id)) {
                counts[e.custom_category_id] = (counts[e.custom_category_id] || 0) + 1;
              } else {
                uncat++;
              }
            }
            return {
              entry_type: et,
              total_count: total,
              uncategorized_count: uncat,
              categories: cats.map(c => ({ ...structuredClone(c), entry_count: counts[c.id] || 0 }))
            };
          }
          case "get_entries_by_view": {
            requireUnlocked();
            const et = String(args.entryType || "").toLowerCase();
            const view = String(args.view || "").toLowerCase();
            const typeEntries = db.entries.filter(e => e.category === et);
            if (view === "all") return structuredClone(typeEntries);
            if (view === "uncategorized") {
              const valid = new Set(db.custom_categories.filter(c => c.entry_type === et).map(c => c.id));
              return structuredClone(typeEntries.filter(e => !e.custom_category_id || !valid.has(e.custom_category_id)));
            }
            if (view === "category") {
              const cid = args.categoryId;
              const exists = db.custom_categories.some(c => c.id === cid && c.entry_type === et);
              if (!exists) throw "Category not found for this vault type";
              return structuredClone(typeEntries.filter(e => e.custom_category_id === cid));
            }
            throw "Invalid view mode";
          }
          case "create_custom_category": {
            requireUnlocked();
            const et = String(args.entryType || "").toLowerCase();
            if (!VALID_TYPES.includes(et)) throw "Invalid entry type";
            const name = validateName(args.name);
            const icon = validateIcon(args.icon);
            if (db.custom_categories.some(c => c.entry_type === et && c.name.toLowerCase() === name.toLowerCase())) {
              throw "A category named '" + name + "' already exists in this vault type";
            }
            const nextOrder = db.custom_categories.filter(c => c.entry_type === et).length;
            const t = nowIso();
            const cat = {
              id: "cat-" + (idSeq++),
              entry_type: et,
              name,
              icon,
              sort_order: nextOrder,
              created_at: t,
              updated_at: t
            };
            db.custom_categories.push(cat);
            return structuredClone(cat);
          }
          case "rename_custom_category": {
            requireUnlocked();
            const cat = db.custom_categories.find(c => c.id === args.categoryId);
            if (!cat) throw "Category not found";
            const name = validateName(args.newName);
            if (db.custom_categories.some(c => c.entry_type === cat.entry_type && c.id !== cat.id && c.name.toLowerCase() === name.toLowerCase())) {
              throw "A category named '" + name + "' already exists in this vault type";
            }
            cat.name = name;
            cat.updated_at = nowIso();
            return structuredClone(cat);
          }
          case "update_custom_category_icon": {
            requireUnlocked();
            const cat = db.custom_categories.find(c => c.id === args.categoryId);
            if (!cat) throw "Category not found";
            cat.icon = validateIcon(args.icon);
            cat.updated_at = nowIso();
            return structuredClone(cat);
          }
          case "reorder_custom_categories": {
            requireUnlocked();
            const et = String(args.entryType || "").toLowerCase();
            const ids = args.orderedCategoryIds || [];
            const typeCats = db.custom_categories.filter(c => c.entry_type === et);
            if (ids.length !== typeCats.length) throw "Order mismatch";
            ids.forEach((cid, idx) => {
              const c = typeCats.find(x => x.id === cid);
              if (!c) throw "Foreign category ID";
              c.sort_order = idx;
              c.updated_at = nowIso();
            });
            return structuredClone(typeCats.sort((a, b) => a.sort_order - b.sort_order));
          }
          case "delete_custom_category": {
            requireUnlocked();
            const idx = db.custom_categories.findIndex(c => c.id === args.categoryId);
            if (idx === -1) throw "Category not found";
            const removed = db.custom_categories.splice(idx, 1)[0];
            let moved = 0;
            for (const e of db.entries) {
              if (e.custom_category_id === removed.id) {
                e.custom_category_id = null;
                moved++;
              }
            }
            db.custom_categories
              .filter(c => c.entry_type === removed.entry_type)
              .sort((a, b) => a.sort_order - b.sort_order)
              .forEach((c, i) => { c.sort_order = i; });
            return moved;
          }
          case "move_entries_to_category": {
            requireUnlocked();
            const et = String(args.entryType || "").toLowerCase();
            const ids = args.entryIds || [];
            const dest = args.targetCategoryId || null;
            if (dest && !db.custom_categories.some(c => c.id === dest && c.entry_type === et)) {
              throw "Destination category not found";
            }
            let moved = 0;
            for (const id of ids) {
              const e = db.entries.find(x => x.id === id);
              if (!e || e.category !== et) throw "Entry invalid";
              if (e.custom_category_id !== dest) {
                e.custom_category_id = dest;
                e.modified_at = nowIso();
                moved++;
              }
            }
            return moved;
          }
          default:
            throw "Unhandled mock IPC command: " + cmd;
        }
      }
    }
  };
})();
`;

async function measureLayout(cdp, label, checkSelector = ".screen.active") {
  const m = await cdp.eval(`
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    await wait(60);
    const docSw = document.documentElement.scrollWidth;
    const docCw = document.documentElement.clientWidth;
    const appEl = document.getElementById("app");
    const target = document.querySelector(${JSON.stringify(checkSelector)}) || appEl;
    const targetRect = target.getBoundingClientRect();

    // Check any active modal too (including text wrapping inside modal children)
    const activeModal = document.querySelector(".modal-overlay.active .modal-dialog");
    const modalRect = activeModal ? activeModal.getBoundingClientRect() : null;
    let modalOverflowX = activeModal ? Math.max(0, activeModal.scrollWidth - activeModal.clientWidth) : 0;
    if (activeModal) {
      for (const el of activeModal.querySelectorAll(".modal-title, .modal-description, .modal-error, .move-confirm-banner")) {
        if (el.offsetWidth > 0) {
          modalOverflowX = Math.max(modalOverflowX, el.scrollWidth - el.clientWidth);
        }
      }
    }

    // Check visible header buttons stay strictly within the 376px viewport (catches overflow hidden masking)
    let headerClipped = 0;
    for (const btn of target.querySelectorAll(".app-header button")) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -1 || r.right > window.innerWidth + 1) headerClipped++;
    }

    // Check scrollable body inside screen
    const bodyEl = target.querySelector(".dashboard-content, .entry-scroll-content, .settings-content") || target;
    const bodyOverflowX = Math.max(0, bodyEl.scrollWidth - bodyEl.clientWidth);

    // Check overlap between sibling category tiles or manage rows
    let overlaps = 0;
    const tiles = Array.from(target.querySelectorAll(".custom-category-tile, .manage-cat-row"));
    for (let i = 0; i < tiles.length; i++) {
      const a = tiles[i].getBoundingClientRect();
      if (a.width === 0 || a.height === 0) continue;
      if (a.right > docCw + 1) overlaps++;
      for (let j = i + 1; j < tiles.length; j++) {
        const b = tiles[j].getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const interX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const interY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (interX > 1 && interY > 1) overlaps++;
      }
    }

    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      docScrollWidth: docSw,
      docClientWidth: docCw,
      docOverflowX: Math.max(0, docSw - docCw),
      bodyOverflowX,
      modalOverflowX,
      headerClipped,
      modalFitsViewport: modalRect
        ? (modalRect.left >= 0 && modalRect.right <= window.innerWidth + 1 && modalRect.top >= 0 && modalRect.bottom <= window.innerHeight + 1)
        : true,
      overlaps
    };
  `);

  console.log(
    `[LAYOUT 376x572] ${label}: viewport=${m.viewportWidth}x${m.viewportHeight}, docOverflowX=${m.docOverflowX}px, bodyOverflowX=${m.bodyOverflowX}px, modalOverflowX=${m.modalOverflowX}px, headerClipped=${m.headerClipped}, modalFits=${m.modalFitsViewport}, overlaps=${m.overlaps}`
  );
  assert.equal(m.docOverflowX, 0, `${label}: horizontal document overflow (${m.docOverflowX}px)`);
  assert.equal(m.bodyOverflowX, 0, `${label}: horizontal body overflow (${m.bodyOverflowX}px)`);
  assert.equal(m.modalOverflowX, 0, `${label}: horizontal modal overflow (${m.modalOverflowX}px)`);
  assert.equal(m.headerClipped, 0, `${label}: header buttons clipped outside 376px viewport (${m.headerClipped})`);
  assert.equal(m.modalFitsViewport, true, `${label}: modal clipped outside 376x572 viewport`);
  assert.equal(m.overlaps, 0, `${label}: overlapping or clipped tiles/rows (${m.overlaps})`);
  return m;
}

async function run() {
  const browserPath = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vult-edge-e2e-"));
  const { server, baseUrl } = await startStaticServer(srcDir);
  let proc = null;
  let cdp = null;
  const pageErrors = [];

  try {
    console.log(`Launching real headless browser: ${browserPath}`);
    const launched = await launchEdgeCdp(browserPath, userDataDir);
    proc = launched.proc;

    cdp = new CdpClient(launched.pageWsUrl);
    await cdp.connect();

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 376,
      height: 572,
      deviceScaleFactor: 1,
      mobile: false
    });

    cdp.on("Runtime.exceptionThrown", (params) => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        "Unknown page exception";
      pageErrors.push(desc);
    });

    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: MOCK_TAURI_INIT_SCRIPT
    });

    await cdp.send("Page.navigate", { url: baseUrl });
    await new Promise((r) => setTimeout(r, 400));

    // Unlock vault via UI
    await cdp.eval(`
      const pwd = document.getElementById("unlock-password");
      pwd.value = "SyntheticMasterPass!";
      document.getElementById("unlock-submit-btn").click();
      await new Promise(r => setTimeout(r, 200));
    `);

    // 1. Verify Dashboard heading renamed to "Vault Types" & 10 types present
    const dashInfo = await cdp.eval(`
      const heading = document.querySelector("#dash-categories-section .section-title")?.textContent?.trim();
      const tiles = Array.from(document.querySelectorAll("#category-grid .category-tile")).map(t => t.dataset.entryType);
      return { heading, tileCount: tiles.length, tiles, xss: window.__xss };
    `);
    assert.equal(dashInfo.heading, "Vault Types", "Dashboard heading must be 'Vault Types'");
    assert.equal(dashInfo.tileCount, 10, "Dashboard must show exact 10 V1 vault types");
    assert.equal(dashInfo.xss, undefined, "Dashboard must not execute XSS from entry fields");
    await measureLayout(cdp, "Dashboard (Vault Types)");

    // 2. Navigate into Logins -> Category Overview (empty categories state)
    await cdp.eval(`
      document.querySelector('.category-tile[data-entry-type="login"]').click();
      await new Promise(r => setTimeout(r, 200));
    `);
    const emptyOverview = await cdp.eval(`
      return {
        header: document.getElementById("cat-header-text").textContent,
        hasEmptyPrompt: !!document.getElementById("overview-create-first-cat-btn"),
        allBtnText: document.getElementById("sys-view-all-btn")?.textContent,
        uncatBtnText: document.getElementById("sys-view-uncategorized-btn")?.textContent
      };
    `);
    assert.equal(emptyOverview.header, "Logins");
    assert.equal(emptyOverview.hasEmptyPrompt, true);
    assert.ok(emptyOverview.allBtnText.includes("All Logins"));
    assert.ok(emptyOverview.uncatBtnText.includes("Uncategorized"));

    // 3. Open Create Category Modal -> measure layout -> test reserved name error -> create "Work"
    await cdp.eval(`
      document.getElementById("overview-new-cat-btn").click();
      await new Promise(r => setTimeout(r, 120));
    `);
    await measureLayout(cdp, "Category Creation Modal");

    const reservedErr = await cdp.eval(`
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "Uncategorized";
      inp.dispatchEvent(new Event("input"));
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 120));
      return document.getElementById("modal-cat-error").textContent;
    `);
    assert.ok(reservedErr.toLowerCase().includes("reserved"), `Expected reserved error, got: ${reservedErr}`);

    await cdp.eval(`
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "Work";
      inp.dispatchEvent(new Event("input"));
      document.querySelector('.icon-picker-cell[data-icon-id="briefcase"]').click();
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    // Create a 50-char category AND an HTML-injection-attempt category name
    await cdp.eval(`
      document.getElementById("overview-new-cat-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "Enterprise Cloud Infrastructure Production Secrets";
      inp.dispatchEvent(new Event("input"));
      document.querySelector('.icon-picker-cell[data-icon-id="server"]').click();
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));

      document.getElementById("overview-new-cat-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const inp2 = document.getElementById("modal-cat-name-input");
      inp2.value = '<img src=x onerror="window.__xss=77">School';
      inp2.dispatchEvent(new Event("input"));
      document.querySelector('.icon-picker-cell[data-icon-id="book"]').click();
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    const overviewCheck = await cdp.eval(`
      const tiles = Array.from(document.querySelectorAll(".custom-category-tile"));
      const injectedImgs = document.querySelectorAll("#screen-category img").length;
      return {
        count: tiles.length,
        names: tiles.map(t => t.querySelector(".custom-category-name").textContent),
        injectedImgs,
        xss: window.__xss
      };
    `);
    assert.equal(overviewCheck.count, 3);
    assert.equal(overviewCheck.injectedImgs, 0, "HTML in category name must NOT render <img> element");
    assert.equal(overviewCheck.xss, undefined, "HTML in category name must NOT execute JS");
    assert.ok(overviewCheck.names[2].includes('<img src=x onerror="window.__xss=77">School'));
    await measureLayout(cdp, "Category Overview (with 50-char & XSS names)");

    // 4. Test Overview Search
    const searchRes = await cdp.eval(`
      const s = document.getElementById("cat-search");
      s.value = "GitHub";
      s.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 200));
      const matched = Array.from(document.querySelectorAll("#screen-category .entry-item-title")).map(e => e.textContent);
      document.getElementById("cat-search-clear").click();
      await new Promise(r => setTimeout(r, 120));
      return matched;
    `);
    assert.deepEqual(searchRes, ["GitHub Corp"]);

    // 5. Open All Entries -> measure layout -> quick Move single entry -> Bulk Select + Confirm Move!
    await cdp.eval(`
      document.getElementById("sys-view-all-btn").click();
      await new Promise(r => setTimeout(r, 200));
    `);
    await measureLayout(cdp, "All Entries View");

    // Quick Move first entry without opening detail
    await cdp.eval(`
      document.querySelector("#screen-category .entry-move-btn").click();
      await new Promise(r => setTimeout(r, 120));
    `);
    await measureLayout(cdp, "Move to Category Modal (Single)");
    await cdp.eval(`
      const workOpt = Array.from(document.querySelectorAll(".move-dest-option"))
        .find(b => b.querySelector(".move-dest-name").textContent === "Work");
      workOpt.click();
      document.getElementById("modal-move-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    // Bulk Select both entries and confirm bulk move to "Work"
    const bulkInfo = await cdp.eval(`
      document.getElementById("cat-select-btn").click();
      await new Promise(r => setTimeout(r, 80));
      document.querySelectorAll("#screen-category .entry-item").forEach(el => el.click());
      await new Promise(r => setTimeout(r, 80));
      const countTxt = document.getElementById("cat-bulk-count").textContent;
      document.getElementById("cat-bulk-move-btn").click();
      await new Promise(r => setTimeout(r, 120));
      const bannerTxt = document.getElementById("modal-move-confirm-banner").textContent;
      const btnTxt = document.getElementById("modal-move-submit-btn").textContent;
      const workOpt = Array.from(document.querySelectorAll(".move-dest-option"))
        .find(b => b.querySelector(".move-dest-name").textContent === "Work");
      workOpt.click();
      const updatedBanner = document.getElementById("modal-move-confirm-banner").textContent;
      document.getElementById("modal-move-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
      return { countTxt, bannerTxt, btnTxt, updatedBanner };
    `);
    assert.equal(bulkInfo.countTxt, "2 selected");
    assert.ok(bulkInfo.btnTxt.includes("Confirm Move (2)"));
    assert.ok(bulkInfo.updatedBanner.includes("Work"));

    // 6. Navigate back to Overview -> open Uncategorized (now count === 0!) -> verify still accessible!
    await cdp.eval(`
      document.getElementById("cat-back-btn").click();
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("sys-view-uncategorized-btn").click();
      await new Promise(r => setTimeout(r, 200));
    `);
    const uncatZero = await cdp.eval(`
      return {
        header: document.getElementById("cat-header-text").textContent,
        emptyText: document.querySelector("#screen-category .empty-state-text")?.textContent
      };
    `);
    assert.equal(uncatZero.header, "Logins / Uncategorized");
    assert.ok(uncatZero.emptyText.includes("No uncategorized"));
    await measureLayout(cdp, "Uncategorized View (0 entries)");

    // 7. Navigate back -> open "Work" Category Contents -> verify both entries present & layout clean
    await cdp.eval(`
      document.getElementById("cat-back-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const workTile = Array.from(document.querySelectorAll("#screen-category .custom-category-tile"))
        .find(t => t.querySelector(".custom-category-name").textContent === "Work");
      workTile.click();
      await new Promise(r => setTimeout(r, 200));
    `);
    const workContents = await cdp.eval(`
      return {
        header: document.getElementById("cat-header-text").textContent,
        entryCount: document.querySelectorAll("#screen-category .entry-item").length
      };
    `);
    assert.equal(workContents.header, "Logins / Work");
    assert.equal(workContents.entryCount, 2);
    await measureLayout(cdp, "Category Contents View");

    // 8. Go back to Overview -> Open Manage Categories -> Reorder, Icon Picker, Rename, Delete!
    await cdp.eval(`
      document.getElementById("cat-back-btn").click();
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("cat-manage-btn").click();
      await new Promise(r => setTimeout(r, 200));
    `);
    await measureLayout(cdp, "Manage Categories View");

    // Reorder via accessible Down arrow on first item ("Work")
    const afterReorder = await cdp.eval(`
      const firstDown = document.querySelector(".manage-cat-row .manage-down-btn");
      firstDown.click();
      await new Promise(r => setTimeout(r, 200));
      return Array.from(document.querySelectorAll(".manage-cat-name")).map(el => el.textContent);
    `);
    assert.equal(afterReorder[1], "Work", "Accessible down button must move 'Work' to index 1");

    // Open Icon Picker modal -> measure layout -> change icon to "shield"
    await cdp.eval(`
      document.querySelector(".manage-icon-btn").click();
      await new Promise(r => setTimeout(r, 120));
    `);
    await measureLayout(cdp, "Category Icon Picker Modal");
    await cdp.eval(`
      document.querySelector('.icon-picker-cell[data-icon-id="shield"]').click();
      document.getElementById("modal-icon-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    // Open Rename modal on "Work" -> measure layout -> rename to "Work Core"
    await cdp.eval(`
      const workRow = Array.from(document.querySelectorAll(".manage-cat-row"))
        .find(r => r.querySelector(".manage-cat-name").textContent === "Work");
      workRow.querySelector(".manage-rename-btn").click();
      await new Promise(r => setTimeout(r, 120));
    `);
    await measureLayout(cdp, "Category Rename Modal");
    await cdp.eval(`
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "Work Core";
      inp.dispatchEvent(new Event("input"));
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    // Delete "Work Core" -> verify confirmation dialog explains Uncategorized -> confirm -> verify 0 entries deleted!
    const deleteCheck = await cdp.eval(`
      const workRow = Array.from(document.querySelectorAll(".manage-cat-row"))
        .find(r => r.querySelector(".manage-cat-name").textContent === "Work Core");
      workRow.querySelector(".manage-delete-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const desc = document.querySelector("#confirm-modal .modal-description").textContent;
      document.getElementById("modal-confirm-btn").click();
      await new Promise(r => setTimeout(r, 250));
      const loginEntries = window.__MOCK_DB__.entries.filter(e => e.category === "login");
      return {
        desc,
        remainingLoginEntries: loginEntries.length,
        allUncategorized: loginEntries.every(e => e.custom_category_id === null)
      };
    `);
    assert.ok(deleteCheck.desc.includes("Uncategorized"), "Delete dialog must mention Uncategorized");
    assert.ok(deleteCheck.desc.includes("No entries or secrets will be deleted"));
    assert.equal(deleteCheck.remainingLoginEntries, 2, "Deleting category must NEVER delete entries");
    assert.equal(deleteCheck.allUncategorized, true);

    // 9. Bug 8.1 Regression: Edit recovery_code entry (previously crashed with ReferenceError: cleanCodeLine)
    const recoveryCheck = await cdp.eval(`
      window.__VULT_APP__.detailCtrl.loadEntry("seed-recovery-1");
      window.__VULT_APP__.showScreen("detail");
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("detail-edit-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const codesVal = document.getElementById("f-codes").value;
      document.getElementById("form-save-btn").click();
      await new Promise(r => setTimeout(r, 250));
      const updated = window.__MOCK_DB__.entries.find(e => e.id === "seed-recovery-1");
      return {
        codesVal,
        usedPreserved: updated.fields.codes[0].used === true && updated.fields.codes[1].used === false,
        unknownPreserved: updated.fields.unknown_recovery_tag === "do-not-drop"
      };
    `);
    assert.ok(recoveryCheck.codesVal.includes("2dj4-xbtz"));
    assert.equal(recoveryCheck.usedPreserved, true, "Recovery code used status must survive edit");
    assert.equal(recoveryCheck.unknownPreserved, true, "Unknown recovery_code subfield must survive edit");

    // 10. Bug 8.2 & 8.3 & Inline Category Create Regression:
    // Edit Login entry with hostile quotes/HTML password + unknown subfields + inline category creation!
    const editSecretCheck = await cdp.eval(`
      window.__VULT_APP__.detailCtrl.loadEntry("seed-login-1");
      window.__VULT_APP__.showScreen("detail");
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("detail-edit-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const loadedPwd = document.getElementById("f-password").value;

      // Create inline category "Finance" from inside Entry Form
      document.getElementById("f-inline-create-cat-btn").click();
      await new Promise(r => setTimeout(r, 120));
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "Finance";
      inp.dispatchEvent(new Event("input"));
      document.querySelector('.icon-picker-cell[data-icon-id="credit-card"]').click();
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));

      const selectedCatValue = document.getElementById("f-custom-category").value;
      document.getElementById("form-save-btn").click();
      await new Promise(r => setTimeout(r, 250));

      const saved = window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1");
      return {
        loadedPwd,
        savedPwd: saved.fields.password,
        unknownSubfield: saved.fields.unknown_vendor_meta,
        topExtra: saved.extra_top_flag,
        favoritePreserved: saved.favorite,
        assignedCatId: saved.custom_category_id,
        selectedCatValue,
        xss: window.__xss
      };
    `);
    assert.equal(editSecretCheck.loadedPwd, 'P@ss"word<script>window.__xss=99</script>&1');
    assert.equal(editSecretCheck.savedPwd, 'P@ss"word<script>window.__xss=99</script>&1');
    assert.deepEqual(editSecretCheck.unknownSubfield, { keep: 123, nested: "preserved" });
    assert.equal(editSecretCheck.topExtra, "keep-top");
    assert.equal(editSecretCheck.favoritePreserved, true);
    assert.ok(editSecretCheck.assignedCatId && editSecretCheck.assignedCatId === editSecretCheck.selectedCatValue);
    assert.equal(editSecretCheck.xss, undefined);

    // 10b. Bug 8.2 Secure Note Textarea Breakout & Newlines + Unicode Preservation
    const secureNoteCheck = await cdp.eval(`
      const hostileNote = 'Line 1\\n</textarea><img src=x onerror="window.__xss=88">\\n"Quotes" & \\'Single\\' 🔑日本語';
      window.__VULT_APP__.formCtrl.setupNew("secure_note", null);
      window.__VULT_APP__.showScreen("form");
      await new Promise(r => setTimeout(r, 150));
      document.getElementById("f-title").value = "Hostile Note <Test>";
      document.getElementById("f-content").value = hostileNote;
      document.getElementById("form-save-btn").click();
      await new Promise(r => setTimeout(r, 250));

      // Re-open in edit form and verify zero truncation & zero XSS
      const created = window.__MOCK_DB__.entries.find(e => e.title === "Hostile Note <Test>");
      window.__VULT_APP__.formCtrl.setupEdit(created);
      window.__VULT_APP__.showScreen("form");
      await new Promise(r => setTimeout(r, 150));
      const reloadedContent = document.getElementById("f-content").value;
      document.getElementById("form-save-btn").click();
      await new Promise(r => setTimeout(r, 250));
      const savedAfterEdit = window.__MOCK_DB__.entries.find(e => e.id === created.id);
      return {
        hostileNote,
        reloadedContent,
        savedContent: savedAfterEdit.fields.content,
        injectedImgs: document.querySelectorAll("#screen-entry-form img, #screen-entry-detail img").length,
        xss: window.__xss
      };
    `);
    assert.equal(secureNoteCheck.reloadedContent, secureNoteCheck.hostileNote);
    assert.equal(secureNoteCheck.savedContent, secureNoteCheck.hostileNote);
    assert.equal(secureNoteCheck.injectedImgs, 0);
    assert.equal(secureNoteCheck.xss, undefined);

    // 11. Bug 8.4 Regression: Modal Cleanup & Volatile State Wipe on Vault Lock
    const lockCleanup = await cdp.eval(`
      // Open Manage Categories and open Create Category modal, then lockVault()!
      window.__VULT_APP__.catCtrl.loadCategory("login");
      window.__VULT_APP__.showScreen("category");
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("overview-new-cat-btn").click();
      await new Promise(r => setTimeout(r, 120));
      const modalOpenBefore = document.querySelectorAll(".modal-overlay.active").length;

      await window.__VULT_APP__.lockVault();
      await new Promise(r => setTimeout(r, 150));

      return {
        modalOpenBefore,
        activeModalsAfter: document.querySelectorAll(".modal-overlay.active").length,
        dynamicOverlaysAfter: document.querySelectorAll(".modal-overlay:not(#confirm-modal)").length,
        lockScreenActive: document.getElementById("screen-lock").classList.contains("active"),
        dashListEmpty: document.getElementById("entries-list").innerHTML === "",
        catContentEmpty: document.getElementById("cat-view-content").innerHTML === "",
        detailBodyEmpty: document.getElementById("detail-body").innerHTML === "",
        formBodyEmpty: document.getElementById("form-fields-container").innerHTML === ""
      };
    `);
    assert.equal(lockCleanup.modalOpenBefore, 1);
    assert.equal(lockCleanup.activeModalsAfter, 0, "All modals must close on vault lock");
    assert.equal(lockCleanup.dynamicOverlaysAfter, 0, "Dynamic modals must be removed on vault lock");
    assert.equal(lockCleanup.lockScreenActive, true);
    assert.equal(lockCleanup.dashListEmpty, true);
    assert.equal(lockCleanup.catContentEmpty, true);
    assert.equal(lockCleanup.detailBodyEmpty, true);
    assert.equal(lockCleanup.formBodyEmpty, true);

    // 12. Verify Unlock again + Settings Compatibility Warning Note + Auto-Lock Modal Cleanup
    const autoLockCheck = await cdp.eval(`
      // Unlock again after lockVault() reset
      const pwd = document.getElementById("unlock-password");
      pwd.value = "SyntheticMasterPass!";
      document.getElementById("unlock-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));

      // Check Settings screen compatibility warning note
      document.getElementById("dash-settings-btn").click();
      await new Promise(r => setTimeout(r, 150));
      const compatNote = document.getElementById("set-compat-note")?.textContent || "";

      // Open Category screen + confirm modal, then simulate auto-lock expiry
      document.getElementById("set-back-btn").click();
      await new Promise(r => setTimeout(r, 150));
      document.querySelector('.category-tile[data-entry-type="login"]').click();
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("cat-manage-btn").click();
      await new Promise(r => setTimeout(r, 150));
      document.querySelector(".manage-delete-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const confirmOpenBefore = document.getElementById("confirm-modal").classList.contains("active");

      // Simulate automatic inactivity lock triggering lockVault()
      window.__VULT_APP__.autoLockMinutes = 1;
      window.__VULT_APP__.lastActivity = Date.now() - 120000;
      if (Date.now() - window.__VULT_APP__.lastActivity >= window.__VULT_APP__.autoLockMinutes * 60 * 1000) {
        await window.__VULT_APP__.lockVault();
      }
      await new Promise(r => setTimeout(r, 150));

      return {
        compatNote,
        confirmOpenBefore,
        confirmOpenAfter: document.getElementById("confirm-modal").classList.contains("active"),
        lockScreenActive: document.getElementById("screen-lock").classList.contains("active"),
        catContentEmpty: document.getElementById("cat-view-content").innerHTML === ""
      };
    `);
    assert.ok(autoLockCheck.compatNote.includes("older V1 build"), "Settings must display older-V1 compatibility warning");
    assert.equal(autoLockCheck.confirmOpenBefore, true);
    assert.equal(autoLockCheck.confirmOpenAfter, false, "Confirm modal must close on auto-lock");
    assert.equal(autoLockCheck.lockScreenActive, true);
    assert.equal(autoLockCheck.catContentEmpty, true);

    // 13. Unlock again -> Review Regression: Overview search survives Quick Move
    //     + Category view -> Manage -> Rename while viewing -> Delete while viewing -> Drag-and-Drop Reorder
    await cdp.eval(`
      const pwd = document.getElementById("unlock-password");
      pwd.value = "SyntheticMasterPass!";
      document.getElementById("unlock-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
      document.querySelector('.category-tile[data-entry-type="login"]').click();
      await new Promise(r => setTimeout(r, 200));
    `);

    const overviewQuickMove = await cdp.eval(`
      const s = document.getElementById("cat-search");
      s.value = "GitHub";
      s.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 200));
      const beforeCount = document.querySelectorAll("#screen-category .entry-item").length;
      document.querySelector("#screen-category .entry-move-btn").click();
      await new Promise(r => setTimeout(r, 120));
      // Move GitHub Corp to Uncategorized
      document.querySelector('.move-dest-option[data-dest-id=""]').click();
      document.getElementById("modal-move-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
      const afterCount = document.querySelectorAll("#screen-category .entry-item").length;
      const chipText = document.querySelector("#screen-category .entry-cat-chip")?.textContent || "";
      document.getElementById("cat-search-clear").click();
      await new Promise(r => setTimeout(r, 120));
      return { beforeCount, afterCount, chipText };
    `);
    assert.equal(overviewQuickMove.beforeCount, 1);
    assert.equal(overviewQuickMove.afterCount, 1, "Overview search results must remain visible after Quick Move");
    assert.equal(overviewQuickMove.chipText, "Uncategorized");

    // 14. Review Regression: Manage/Rename/Delete directly while viewing a Category + HTML5 Drag-and-Drop Reorder
    await cdp.eval(`
      // Create a 50-char no-space category to stress wrapping & Manage-from-Category flow
      document.getElementById("overview-new-cat-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "NoSpaceCategoryNameThatIsFiftyCharactersLong123456";
      inp.dispatchEvent(new Event("input"));
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));

      // Open that category directly
      const longTile = Array.from(document.querySelectorAll("#screen-category .custom-category-tile"))
        .find(t => t.querySelector(".custom-category-name").textContent === "NoSpaceCategoryNameThatIsFiftyCharactersLong123456");
      longTile.click();
      await new Promise(r => setTimeout(r, 200));
    `);
    await measureLayout(cdp, "Category Contents View (50-char no-space + Manage button)");

    // Open Manage directly from Category Contents -> test HTML5 drag-and-drop -> Rename while viewing -> Back!
    const manageFromCat = await cdp.eval(`
      const manageVisible = getComputedStyle(document.getElementById("cat-manage-btn")).display !== "none";
      document.getElementById("cat-manage-btn").click();
      await new Promise(r => setTimeout(r, 200));

      // HTML5 Drag-and-Drop: drag last row onto first row
      const rows = Array.from(document.querySelectorAll(".manage-cat-row"));
      const beforeOrder = rows.map(r => r.querySelector(".manage-cat-name").textContent);
      const lastRow = rows[rows.length - 1];
      const firstRow = rows[0];
      const dt = new DataTransfer();
      lastRow.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
      firstRow.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      firstRow.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      lastRow.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
      await new Promise(r => setTimeout(r, 250));
      const afterDragOrder = Array.from(document.querySelectorAll(".manage-cat-name")).map(el => el.textContent);

      // Open Delete confirm modal on 50-char no-space category to verify zero modal text clipping, then cancel
      const longRow = Array.from(document.querySelectorAll(".manage-cat-row"))
        .find(r => r.querySelector(".manage-cat-name").textContent === "NoSpaceCategoryNameThatIsFiftyCharactersLong123456");
      longRow.querySelector(".manage-delete-btn").click();
      await new Promise(r => setTimeout(r, 120));
      return { manageVisible, beforeOrder, afterDragOrder };
    `);
    assert.equal(manageFromCat.manageVisible, true, "Manage button must be reachable while viewing a category");
    assert.equal(
      manageFromCat.afterDragOrder[0],
      manageFromCat.beforeOrder[manageFromCat.beforeOrder.length - 1],
      "HTML5 drag-and-drop must move dragged category to drop target index"
    );
    await measureLayout(cdp, "Delete Confirm Modal (50-char no-space category)");

    const renameThenDeleteWhileViewing = await cdp.eval(`
      document.getElementById("modal-cancel-btn").click();
      await new Promise(r => setTimeout(r, 100));

      // Rename the currently viewed category while in Manage, then click Back -> must land on renamed category!
      const longRow = Array.from(document.querySelectorAll(".manage-cat-row"))
        .find(r => r.querySelector(".manage-cat-name").textContent === "NoSpaceCategoryNameThatIsFiftyCharactersLong123456");
      longRow.querySelector(".manage-rename-btn").click();
      await new Promise(r => setTimeout(r, 100));
      const inp = document.getElementById("modal-cat-name-input");
      inp.value = "ViewedAndRenamed";
      inp.dispatchEvent(new Event("input"));
      document.getElementById("modal-cat-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));

      document.getElementById("cat-back-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const headerAfterRenameBack = document.getElementById("cat-header-text").textContent;

      // Now open Manage again and DELETE "ViewedAndRenamed", then click Back -> must land cleanly on Overview!
      document.getElementById("cat-manage-btn").click();
      await new Promise(r => setTimeout(r, 150));
      const renRow = Array.from(document.querySelectorAll(".manage-cat-row"))
        .find(r => r.querySelector(".manage-cat-name").textContent === "ViewedAndRenamed");
      renRow.querySelector(".manage-delete-btn").click();
      await new Promise(r => setTimeout(r, 100));
      document.getElementById("modal-confirm-btn").click();
      await new Promise(r => setTimeout(r, 250));

      document.getElementById("cat-back-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const headerAfterDeleteBack = document.getElementById("cat-header-text").textContent;
      const hasSysAll = !!document.getElementById("sys-view-all-btn");
      return { headerAfterRenameBack, headerAfterDeleteBack, hasSysAll };
    `);
    assert.equal(renameThenDeleteWhileViewing.headerAfterRenameBack, "Logins / ViewedAndRenamed");
    assert.equal(renameThenDeleteWhileViewing.headerAfterDeleteBack, "Logins");
    assert.equal(renameThenDeleteWhileViewing.hasSysAll, true);

    // 15. Review Regression: Bulk Select + Filter Pill prunes hidden entries so hidden entries are NOT moved
    const bulkFilterPrune = await cdp.eval(`
      // Assign seed-login-1 to Finance, keep seed-login-2 Uncategorized
      const finCat = window.__MOCK_DB__.custom_categories.find(c => c.name === "Finance");
      window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1").custom_category_id = finCat.id;
      window.__MOCK_DB__.entries.find(e => e.id === "seed-login-2").custom_category_id = null;

      document.getElementById("sys-view-all-btn").click();
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("cat-select-btn").click();
      await new Promise(r => setTimeout(r, 80));
      document.querySelectorAll("#screen-category .entry-item").forEach(el => el.click());
      await new Promise(r => setTimeout(r, 80));
      const selectedAll = document.getElementById("cat-bulk-count").textContent;

      // Switch filter pill to Uncategorized -> seed-login-1 (in Finance) becomes hidden & must be pruned!
      document.querySelector('.filter-pill[data-filter-id="uncategorized"]').click();
      await new Promise(r => setTimeout(r, 100));
      const selectedAfterFilter = document.getElementById("cat-bulk-count").textContent;
      document.getElementById("cat-bulk-cancel-btn").click();
      return { selectedAll, selectedAfterFilter };
    `);
    assert.equal(bulkFilterPrune.selectedAll, "2 selected");
    assert.equal(bulkFilterPrune.selectedAfterFilter, "1 selected", "Switching filter pill must prune hidden bulk selections");

    // 16. Review Regression: Entry Detail & Entry Form 376x572 header layout with 50-char no-space title
    //     + transient overview error preserving custom_category_id on Edit Save
    await cdp.eval(`
      const e1 = window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1");
      e1.title = "VeryLongTitleWithoutSpacesOrBreaksForHeaderCheck123";
      window.__VULT_APP__.detailCtrl.loadEntry("seed-login-1");
      window.__VULT_APP__.showScreen("detail");
      await new Promise(r => setTimeout(r, 200));
    `);
    await measureLayout(cdp, "Entry Detail (50-char no-space title)");

    const transientSetup = await cdp.eval(`
      const e1 = window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1");
      const origCatId = e1.custom_category_id;
      window.__MOCK_FLAGS__.failOverview = true;
      document.getElementById("detail-edit-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const selectVal = document.getElementById("f-custom-category").value;
      window.__MOCK_FLAGS__.failOverview = false;
      return { origCatId, selectVal };
    `);
    await measureLayout(cdp, "Entry Form (Edit with 50-char title & category select)");

    const transientPreserve = await cdp.eval(`
      document.getElementById("form-save-btn").click();
      await new Promise(r => setTimeout(r, 250));
      return { savedCatId: window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1").custom_category_id };
    `);
    assert.ok(transientSetup.origCatId, "Entry must start assigned to Finance");
    assert.equal(transientSetup.selectVal, transientSetup.origCatId);
    assert.equal(
      transientPreserve.savedCatId,
      transientSetup.origCatId,
      "Transient overview failure must NEVER wipe existing custom_category_id on Save"
    );

    // 17. Review Regression: In-flight get_entry resolving AFTER lockVault() + Generator & Toast cleanup on lock!
    const raceLockCheck = await cdp.eval(`
      // Open Generator so it populates a password, then trigger delayed get_entry + lockVault()
      window.__VULT_APP__.genCtrl.open();
      window.__VULT_APP__.showScreen("generator");
      await new Promise(r => setTimeout(r, 80));
      const genBefore = document.getElementById("gen-pwd-display").textContent.length;

      window.__MOCK_FLAGS__.delayGetEntryMs = 180;
      window.__VULT_APP__.detailCtrl.loadEntry("seed-login-1");
      await new Promise(r => setTimeout(r, 40));
      await window.__VULT_APP__.lockVault();
      await new Promise(r => setTimeout(r, 260));
      window.__MOCK_FLAGS__.delayGetEntryMs = 0;

      return {
        genBefore,
        genAfter: document.getElementById("gen-pwd-display").textContent.length,
        detailBodyAfter: document.getElementById("detail-body").innerHTML.length,
        toastsAfter: document.querySelectorAll("#toast-container .toast").length,
        lockActive: document.getElementById("screen-lock").classList.contains("active")
      };
    `);
    assert.ok(raceLockCheck.genBefore > 0);
    assert.equal(raceLockCheck.genAfter, 0, "Generator display must clear on vault lock");
    assert.equal(raceLockCheck.detailBodyAfter, 0, "In-flight get_entry must NOT leak into DOM after lockVault()");
    assert.equal(raceLockCheck.toastsAfter, 0, "Visible toasts must be cleared on vault lock");
    assert.equal(raceLockCheck.lockActive, true);

    // 18. Setup PIN Confirmation & Digit Counter Verification (prevents blind 5-digit PIN typo)
    const setupPinCheck = await cdp.eval(`
      // Render Setup View by temporarily simulating check_vault_exists=false before checkStatus()
      const origInvoke = window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke = async (cmd, args) => {
        if (cmd === "check_vault_exists") return false;
        return origInvoke(cmd, args);
      };
      await window.__VULT_APP__.lockCtrl.checkStatus();
      await new Promise(r => setTimeout(r, 120));

      const pinInp = document.getElementById("setup-pin");
      const confInp = document.getElementById("setup-pin-confirm");
      const pwdInp = document.getElementById("setup-password");
      const pwdConf = document.getElementById("setup-password-confirm");

      pinInp.value = "1234";
      pinInp.dispatchEvent(new Event("input"));
      const countText = document.getElementById("setup-pin-count").textContent;
      confInp.value = "12345";
      confInp.dispatchEvent(new Event("input"));
      pwdInp.value = "StrongPass123!";
      pwdConf.value = "StrongPass123!";
      document.getElementById("setup-submit-btn").click();
      await new Promise(r => setTimeout(r, 60));
      const mismatchErr = document.getElementById("setup-error").textContent;

      // Toggle eye visibility works
      document.getElementById("setup-pin-toggle").click();
      const revealedType = pinInp.type;

      window.__TAURI__.core.invoke = origInvoke;
      return { countText, mismatchErr, revealedType };
    `);
    assert.equal(setupPinCheck.countText, "4 digits");
    assert.equal(setupPinCheck.mismatchErr, "PINs do not match.");
    assert.equal(setupPinCheck.revealedType, "text");

    // 19. Re-unlock for Privacy Shield, hide_from_recent, Auto-Blur, and Tray Settings verification
    await cdp.eval(`
      window.__MOCK_DB__.settings.auth_mode = "password_only";
      await window.__VULT_APP__.lockCtrl.checkStatus();
      await new Promise(r => setTimeout(r, 80));
      document.getElementById("unlock-password").value = "MasterPassword!";
      document.getElementById("unlock-submit-btn").click();
      await new Promise(r => setTimeout(r, 250));
    `);

    const shieldSweep = await cdp.eval(`
      // Restore clean entry title & add a Finance category so categories and entries both have distinct identifying names
      const e1 = window.__MOCK_DB__.entries.find(e => e.id === "seed-login-1");
      e1.title = "Personal Payroll Portal";
      e1.custom_category_id = null;
      const finCat = window.__MOCK_DB__.custom_categories.find(c => c.name === "Finance");
      const e2 = window.__MOCK_DB__.entries.find(e => e.id === "seed-login-2");
      e2.custom_category_id = finCat ? finCat.id : null;

      window.__VULT_APP__.dashCtrl.loadData();
      window.__VULT_APP__.showScreen("dashboard");
      await new Promise(r => setTimeout(r, 150));

      // Enable Privacy Shield via Dashboard eye toggle
      document.getElementById("dash-privacy-btn").click();
      await new Promise(r => setTimeout(r, 120));
      const dashText = document.getElementById("screen-dashboard").innerText;
      const dashAria = Array.from(document.getElementById("screen-dashboard").querySelectorAll("[aria-label],[data-tooltip],[title]"))
        .map(el => [el.getAttribute("aria-label"), el.dataset.tooltip, el.getAttribute("title")].filter(Boolean).join(" "))
        .join(" ");

      // Search while shielded -> heading masked, results masked
      const dashSearch = document.getElementById("dash-search");
      dashSearch.value = "Payroll";
      dashSearch.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 100));
      const dashSearchText = document.getElementById("screen-dashboard").innerText;
      document.getElementById("dash-search-clear").click();
      await new Promise(r => setTimeout(r, 80));

      // Category Overview & All Entries & Manage while shielded
      window.__VULT_APP__.catCtrl.loadCategory("login");
      window.__VULT_APP__.showScreen("category");
      await new Promise(r => setTimeout(r, 200));
      const catOverviewText = document.getElementById("screen-category").innerText;

      document.getElementById("sys-view-all-btn").click();
      await new Promise(r => setTimeout(r, 200));
      const catAllText = document.getElementById("screen-category").innerText;

      // Entry Detail while shielded -> title, category, username, email, notes all masked; explicit reveal works!
      await window.__VULT_APP__.detailCtrl.loadEntry("seed-login-1");
      window.__VULT_APP__.showScreen("detail");
      await new Promise(r => setTimeout(r, 200));
      const detailEl = document.getElementById("screen-entry-detail");
      const detailTextShielded = detailEl.innerText;
      const detailHtmlShielded = detailEl.innerHTML;

      // Click explicit reveal on the first field (Username = "dev_alice")
      const firstReveal = detailEl.querySelector(".reveal-btn");
      if (firstReveal) firstReveal.click();
      await new Promise(r => setTimeout(r, 60));
      const revealedText = detailEl.innerText;

      // Toggle hide_from_recent on seed-login-1
      const hideCb = document.getElementById("detail-hide-recent-toggle");
      hideCb.checked = true;
      hideCb.dispatchEvent(new Event("change"));
      await new Promise(r => setTimeout(r, 120));

      // Disable shield and return to Dashboard -> Personal Payroll Portal excluded from Recent Entries, but present in Search & Logins count (2)
      document.getElementById("detail-privacy-btn").click();
      await new Promise(r => setTimeout(r, 80));
      document.getElementById("detail-back-btn").click();
      await new Promise(r => setTimeout(r, 180));
      const dashAfterHide = document.getElementById("entries-list").innerText;
      const loginCountAfterHide = document.querySelector('.category-tile[data-entry-type="login"] .badge').textContent;

      dashSearch.value = "Payroll";
      dashSearch.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 100));
      const dashSearchRevealsHidden = document.getElementById("entries-list").innerText;
      document.getElementById("dash-search-clear").click();
      await new Promise(r => setTimeout(r, 80));

      return {
        dashText,
        dashAria,
        dashSearchText,
        catOverviewText,
        catAllText,
        detailTextShielded,
        detailHtmlShielded,
        revealedText,
        dashAfterHide,
        loginCountAfterHide,
        dashSearchRevealsHidden
      };
    `);
    assert.ok(!shieldSweep.dashText.includes("Personal Payroll Portal"), "Dashboard must mask entry title");
    assert.ok(!shieldSweep.dashText.includes("dev_alice"), "Dashboard must mask username");
    assert.ok(!shieldSweep.dashAria.includes("Personal Payroll Portal"), "Aria/tooltip attributes must not leak title");
    assert.ok(!shieldSweep.dashSearchText.includes("Payroll"), "Dashboard search heading/results must not echo query or title");
    assert.ok(!shieldSweep.catOverviewText.includes("Finance"), "Category overview must mask category name");
    assert.ok(!shieldSweep.catAllText.includes("Finance") && !shieldSweep.catAllText.includes("Personal Payroll Portal"), "All Entries view must mask both category pills and entry titles");
    assert.ok(!shieldSweep.detailTextShielded.includes("Personal Payroll Portal"), "Detail view must mask title");
    assert.ok(!shieldSweep.detailTextShielded.includes("dev_alice") && !shieldSweep.detailTextShielded.includes("alice@example.test"), "Detail view must mask username and email");
    assert.ok(!shieldSweep.detailHtmlShielded.includes("Initial note"), "Masked notes must not leak plaintext in DOM");
    assert.ok(shieldSweep.revealedText.includes("dev_alice"), "Explicit field reveal must show field value");
    assert.ok(!shieldSweep.dashAfterHide.includes("Personal Payroll Portal"), "hide_from_recent must exclude entry from Recent Entries");
    assert.equal(shieldSweep.loginCountAfterHide, "2", "Vault type count must still include hidden-from-recent entry");
    assert.ok(shieldSweep.dashSearchRevealsHidden.includes("Personal Payroll Portal"), "Search must still find hidden-from-recent entry");
    await measureLayout(cdp, "Dashboard after Privacy Shield & hide_from_recent");

    // 20. Auto-enable Privacy Shield on focus loss & Settings Tray defaults/toggles (376x572)
    const settingsAndBlur = await cdp.eval(`
      document.getElementById("dash-settings-btn").click();
      await new Promise(r => setTimeout(r, 150));

      const defaults = {
        autoBlur: document.getElementById("set-privacy-auto-blur-toggle").checked,
        startEnabled: document.getElementById("set-privacy-start-enabled-toggle").checked,
        trayEnabled: document.getElementById("set-tray-enabled-toggle").checked,
        trayClose: document.getElementById("set-tray-close-toggle").checked,
        trayMin: document.getElementById("set-tray-minimized-toggle").checked
      };

      // Enable auto-blur and tray icon independently
      document.getElementById("set-privacy-auto-blur-toggle").checked = true;
      document.getElementById("set-privacy-auto-blur-toggle").dispatchEvent(new Event("change"));
      await new Promise(r => setTimeout(r, 100));

      document.getElementById("set-tray-enabled-toggle").checked = true;
      document.getElementById("set-tray-enabled-toggle").dispatchEvent(new Event("change"));
      await new Promise(r => setTimeout(r, 100));

      // Simulate window blur -> shield turns ON immediately, focus regain keeps it ON
      window.dispatchEvent(new Event("blur"));
      await new Promise(r => setTimeout(r, 60));
      const shieldedAfterBlur = window.__VULT_APP__.privacyShield.isEnabled();
      window.dispatchEvent(new Event("focus"));
      await new Promise(r => setTimeout(r, 60));
      const shieldedAfterFocus = window.__VULT_APP__.privacyShield.isEnabled();

      return { defaults, shieldedAfterBlur, shieldedAfterFocus, dbSettings: window.__MOCK_DB__.settings };
    `);
    assert.deepEqual(settingsAndBlur.defaults, {
      autoBlur: false,
      startEnabled: false,
      trayEnabled: false,
      trayClose: false,
      trayMin: false
    });
    assert.equal(settingsAndBlur.shieldedAfterBlur, true);
    assert.equal(settingsAndBlur.shieldedAfterFocus, true);
    assert.equal(settingsAndBlur.dbSettings.tray_enabled, true);
    assert.equal(settingsAndBlur.dbSettings.tray_close_to_tray, false);
    assert.equal(settingsAndBlur.dbSettings.tray_start_minimized, false);
    await measureLayout(cdp, "Settings (with Privacy Shield & System Tray groups)");

    assert.deepEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join("; ")}`);
    console.log("\nALL REAL-BROWSER E2E, SECURITY, BUG-REGRESSION & 376x572 LAYOUT TESTS PASSED!");
  } finally {
    if (cdp) {
      try {
        await Promise.race([
          cdp.send("Browser.close"),
          new Promise(r => setTimeout(r, 1000))
        ]);
      } catch (_) {}
      cdp.close();
    }
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) {}
      proc.unref();
    }
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("E2E TEST FAILED:", err);
    process.exit(1);
  });
