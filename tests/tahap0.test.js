/**
 * Tes regresi Tahap 0 (keamanan kritis) Gudang PB PMI Kota Surakarta.
 * Jalankan: node tests/tahap0.test.js
 * Memuat Auth.gs + Code.gs di VM dengan mock layanan Google Apps Script,
 * plus pemeriksaan statis file repo. Tidak menyentuh data produksi.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0;
function ok(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

/* ---------- Mock GAS ---------- */
const cacheStore = new Map();
const propStore = new Map();
let users = [];
let setupCalls = 0;

const ctx = {
  console,
  APP_CONFIG: {
    APP_NAME: 'GUDANG', INSTANSI: 'PMI', VERSION: 'test',
    SHEETS: { USERS: 'USERS', SETTINGS: 'SETTINGS', LOG_AKTIVITAS: 'LOG_AKTIVITAS' },
    ROLE_PERMISSIONS: {
      'ADMIN': { canManageSettings: true, canManageUsers: true },
      'PETUGAS GUDANG': { canManageSettings: false, canManageUsers: false },
      'PIMPINAN': { canManageSettings: false, canManageUsers: false }
    }
  },
  CacheService: {
    getScriptCache: () => ({
      get: (k) => (cacheStore.has(k) ? cacheStore.get(k) : null),
      put: (k, v) => cacheStore.set(k, String(v)),
      remove: (k) => cacheStore.delete(k),
      removeAll: (ks) => ks.forEach((k) => cacheStore.delete(k))
    })
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => (propStore.has(k) ? propStore.get(k) : null),
      setProperty: (k, v) => propStore.set(k, String(v)),
      deleteProperty: (k) => propStore.delete(k)
    })
  },
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    computeDigest: (algo, raw) =>
      Array.from(crypto.createHash('sha256').update(String(raw), 'utf8').digest())
        .map((b) => (b > 127 ? b - 256 : b)),
    formatDate: () => '2026-12-29 10:00:00'
  },
  ContentService: {
    MimeType: { JSON: 'JSON' },
    createTextOutput: (text) => ({ setMimeType: () => ({ text }) })
  },
  HtmlService: {
    XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
    createTemplateFromFile: () => ({
      evaluate: () => ({
        setTitle: function () { return this; },
        addMetaTag: function () { return this; },
        setXFrameOptionsMode: function () { return this; }
      })
    }),
    createHtmlOutputFromFile: () => ({ getContent: () => '' })
  },
  getCurrentTimestamp: () => '2026-12-29 10:00:00',
  getSheetRecords: () => users,
  updateSheetRecordById: (sheet, key, idCol, idVal, fields) => {
    const u = users.find((x) => String(x[idCol]) === String(idVal));
    if (!u) return false;
    Object.assign(u, fields);
    return true;
  },
  getInitialWarehouseBundle: () => null,
  logUserActivity: () => {},
  setupDatabase: () => {
    setupCalls++;
    return { success: true, spreadsheetId: 'RAHASIA-ID', spreadsheetUrl: 'https://rahasia', message: 'setup ok' };
  }
};
vm.createContext(ctx);
vm.runInContext(read('Utils.gs'), ctx, { filename: 'Utils.gs' });
vm.runInContext(read('Auth.gs'), ctx, { filename: 'Auth.gs' });
vm.runInContext(read('Code.gs'), ctx, { filename: 'Code.gs' });

const admin = {
  id_user: 'U1', username: 'admin', password_hash: ctx.hashPassword('sandi-kuat'),
  nama_lengkap: 'Admin', role: 'ADMIN', jabatan: '', email: '', no_hp: '',
  status_aktif: 'AKTIF'
};

console.log('Auth & sesi');
ok('login dengan hash benar berhasil dan sesi punya expires_at', () => {
  users = [Object.assign({}, admin)];
  const res = ctx.authenticateUser('admin', 'sandi-kuat');
  assert.ok(res.token);
  const sess = JSON.parse(propStore.get('SESSION_' + res.token));
  assert.ok(sess.expires_at > Date.now());
  ctx.__token = res.token;
});
ok('password plaintext di sheet tidak lagi diterima', () => {
  users = [Object.assign({}, admin, { password_hash: 'sandi-kuat' })];
  assert.throws(() => ctx.authenticateUser('admin', 'sandi-kuat'), /salah/);
  users = [Object.assign({}, admin)];
});
ok('sesi kedaluwarsa ditolak dan dihapus dari properties', () => {
  const key = 'SESSION_' + ctx.__token;
  const sess = JSON.parse(propStore.get(key));
  sess.expires_at = Date.now() - 1000;
  propStore.set(key, JSON.stringify(sess));
  cacheStore.delete(key);
  assert.strictEqual(ctx.getSessionUserFromToken(ctx.__token), null);
  assert.strictEqual(propStore.has(key), false);
});
ok('sesi lama tanpa expires_at ditolak', () => {
  propStore.set('SESSION_LAMA', JSON.stringify({ id_user: 'U1', username: 'admin', role: 'ADMIN' }));
  assert.strictEqual(ctx.getSessionUserFromToken('LAMA'), null);
  assert.strictEqual(propStore.has('SESSION_LAMA'), false);
});
ok('role dicek ulang ke sheet (turun role langsung berlaku)', () => {
  users = [Object.assign({}, admin)];
  const res = ctx.authenticateUser('admin', 'sandi-kuat');
  users = [Object.assign({}, admin, { role: 'PIMPINAN' })];
  assert.throws(() => ctx.requireServerPermission(res.token, 'canManageUsers'), /AKSES DITOLAK/);
  ctx.__token2 = res.token;
});
ok('akun dinonaktifkan langsung kehilangan akses', () => {
  users = [Object.assign({}, admin, { status_aktif: 'NONAKTIF' })];
  assert.throws(() => ctx.requireServerPermission(ctx.__token2, null), /tidak lagi aktif/);
});
ok('akun dihapus langsung kehilangan akses', () => {
  users = [];
  assert.throws(() => ctx.requireServerPermission(ctx.__token2, null), /tidak lagi aktif/);
  users = [Object.assign({}, admin)];
});

console.log('Router API');
ok('SETUP_DATABASE tanpa login ditolak dan setup tidak jalan', () => {
  setupCalls = 0;
  const res = ctx.processApiRequest({ action: 'SETUP_DATABASE', token: '', payload: {} });
  assert.strictEqual(res.success, false);
  assert.strictEqual(setupCalls, 0);
});
ok('SETUP_DATABASE oleh Admin jalan tanpa membocorkan ID/URL spreadsheet', () => {
  const login = ctx.authenticateUser('admin', 'sandi-kuat');
  const res = ctx.processApiRequest({ action: 'SETUP_DATABASE', token: login.token, payload: {} });
  assert.strictEqual(res.success, true);
  assert.strictEqual(setupCalls, 1);
  assert.ok(!JSON.stringify(res).includes('RAHASIA'));
});
ok('action lewat GET ditolak, ping tetap jalan, GET tidak memicu setup', () => {
  setupCalls = 0;
  const bad = JSON.parse(ctx.doGet({ parameter: { action: 'LOGIN', token: 'x' } }).text);
  assert.strictEqual(bad.success, false);
  assert.strictEqual(bad.code, 'METHOD_NOT_ALLOWED');
  const ping = JSON.parse(ctx.doGet({ parameter: { ping: '1' } }).text);
  assert.strictEqual(ping.success, true);
  assert.strictEqual(setupCalls, 0);
});

console.log('Statis repo');
const repoFiles = fs.readdirSync(root).filter((f) => /\.(gs|html|md|json|js)$/.test(f));
ok('tidak ada password default lama di file repo mana pun', () => {
  for (const f of repoFiles) {
    const s = read(f);
    for (const pw of ['admin' + '123', 'petugas' + '123', 'pimpinan' + '123']) {
      assert.ok(!s.includes(pw), f + ' masih memuat password default');
    }
  }
});
ok('frontend tanpa fallback lokal / akun demo / ganti URL backend', () => {
  const js = read('JavaScript.html');
  for (const bad of ['handleLocalPreviewFallback', 'fillDemoLogin', 'openGasUrlConfigPopup',
                     'LOCAL_DEMO', '/api/gas', 'PMI_SKA_GAS_WEB_APP_URL']) {
    assert.ok(!js.includes(bad), 'JavaScript.html masih memuat ' + bad);
  }
  assert.ok(js.includes('Data TIDAK tersimpan'));
});
ok('seed admin awal dari Script Properties, bukan password di kode', () => {
  const db = read('Database.gs');
  assert.ok(db.includes('INITIAL_ADMIN_PASSWORD'));
  assert.ok(!/hashPassword\('[^']+'\)/.test(db), 'masih ada hashPassword literal');
});
ok('vercel.json tanpa rewrite /api/gas yang file-nya tidak ada', () => {
  assert.ok(!read('vercel.json').includes('/api/gas'));
});
ok('semua .gs dan script frontend lolos parse sintaks', () => {
  for (const f of repoFiles.filter((x) => x.endsWith('.gs'))) {
    new vm.Script(read(f), { filename: f });
  }
  const jsHtml = read('JavaScript.html');
  const m = jsHtml.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, 'script frontend tidak ditemukan');
  new vm.Script(m[1], { filename: 'JavaScript.html' });
  new vm.Script(read('build-vercel.js'), { filename: 'build-vercel.js' });
});

console.log('\nTAHAP 0: ' + passed + '/' + passed + ' tes lulus');
