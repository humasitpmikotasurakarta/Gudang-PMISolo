/**
 * Tes regresi Tahap 1 Gudang PB PMI Kota Surakarta.
 * Jalankan: node tests/tahap1.test.js  (atau npm test)
 * Hash password v2, migrasi legacy, backup jujur, kerapian repo.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0;
function ok(name, fn) { fn(); passed++; console.log('  ok - ' + name); }

const cacheStore = new Map();
const propStore = new Map();
let users = [];
let driveShouldFail = false;
const logs = [];

const ctx = {
  console,
  APP_CONFIG: {
    APP_NAME: 'GUDANG', INSTANSI: 'PMI', VERSION: 'test', TIMEZONE: 'Asia/Jakarta',
    SHEETS: { USERS: 'USERS', SETTINGS: 'SETTINGS', LOG_AKTIVITAS: 'LOG_AKTIVITAS' },
    ROLE_PERMISSIONS: {
      'ADMIN': { canManageSettings: true, canManageUsers: true },
      'PETUGAS GUDANG': { canManageSettings: false, canManageUsers: false },
      'PIMPINAN': { canManageSettings: false, canManageUsers: false }
    }
  },
  CacheService: { getScriptCache: () => ({
    get: (k) => (cacheStore.has(k) ? cacheStore.get(k) : null),
    put: (k, v) => cacheStore.set(k, String(v)),
    remove: (k) => cacheStore.delete(k),
    removeAll: (ks) => ks.forEach((k) => cacheStore.delete(k))
  }) },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => (propStore.has(k) ? propStore.get(k) : null),
    setProperty: (k, v) => propStore.set(k, String(v)),
    deleteProperty: (k) => propStore.delete(k)
  }) },
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    computeDigest: (algo, raw) =>
      Array.from(crypto.createHash('sha256').update(String(raw), 'utf8').digest())
        .map((b) => (b > 127 ? b - 256 : b)),
    formatDate: () => '20261229_100000'
  },
  ContentService: { MimeType: { JSON: 'JSON' },
    createTextOutput: (text) => ({ setMimeType: () => ({ text }) }) },
  HtmlService: { XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
    createTemplateFromFile: () => ({ evaluate: () => ({
      setTitle: function () { return this; },
      addMetaTag: function () { return this; },
      setXFrameOptionsMode: function () { return this; } }) }),
    createHtmlOutputFromFile: () => ({ getContent: () => '' }) },
  DriveApp: {
    getFoldersByName: () => ({ hasNext: () => false }),
    createFolder: () => ({}),
    getFileById: () => ({
      makeCopy: (name) => {
        if (driveShouldFail) throw new Error('Drive penuh (simulasi)');
        return { getId: () => 'BACKUP-ID', getUrl: () => 'https://drive/backup', name };
      }
    })
  },
  getCurrentTimestamp: () => '2026-12-29 10:00:00',
  getSheetRecords: () => users,
  updateSheetRecordById: (sheet, key, idCol, idVal, fields) => {
    const u = users.find((x) => String(x[idCol]) === String(idVal));
    if (!u) return false;
    Object.assign(u, fields);
    return true;
  },
  insertSheetRecord: () => {},
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  generateUniqueId: (p) => p + '-TEST',
  getInitialWarehouseBundle: () => null,
  logUserActivity: (u, modul, aksi) => logs.push(aksi),
  getDatabaseSpreadsheet: () => ({ getId: () => 'SS-ID', getUrl: () => 'https://sheet' })
};
vm.createContext(ctx);
for (const f of ['Utils.gs', 'Auth.gs', 'Database.gs', 'Code.gs']) {
  // Database.gs/Code.gs hanya didefinisikan, fungsi beratnya tidak dipanggil
  // kecuali createDatabaseBackup/processApiRequest dengan mock di atas.
  if (f === 'Database.gs') {
    const src = read(f);
    const start = src.indexOf('function createDatabaseBackup');
    vm.runInContext(src.slice(start), ctx, { filename: f });
  } else {
    vm.runInContext(read(f), ctx, { filename: f });
  }
}

console.log('Hash password v2');
ok('format v2 dengan salt + iterasi, unik walau password sama', () => {
  const a = ctx.hashPassword('sandi-kuat-123');
  const b = ctx.hashPassword('sandi-kuat-123');
  assert.ok(/^v2\$[0-9a-f]{64}\$10000\$[0-9a-f]{64}$/.test(a), a);
  assert.notStrictEqual(a, b);
});
ok('verifikasi v2 benar/salah', () => {
  const h = ctx.hashPassword('sandi-kuat-123');
  assert.strictEqual(ctx.verifyPassword('sandi-kuat-123', h), true);
  assert.strictEqual(ctx.verifyPassword('sandi-lain', h), false);
  assert.strictEqual(ctx.verifyPassword('sandi-kuat-123', 'v2$rusak'), false);
  assert.strictEqual(ctx.needsPasswordRehash(h), false);
});
ok('hash legacy tetap terverifikasi dan ditandai perlu rehash', () => {
  const legacy = crypto.createHash('sha256')
    .update('sandi-lama::PMI_KOTA_SURAKARTA_WAREHOUSE_SALT_2026', 'utf8').digest('hex');
  assert.strictEqual(ctx.verifyPassword('sandi-lama', legacy), true);
  assert.strictEqual(ctx.verifyPassword('salah', legacy), false);
  assert.strictEqual(ctx.needsPasswordRehash(legacy), true);
});
ok('login legacy otomatis upgrade hash ke v2 di sheet', () => {
  const legacy = crypto.createHash('sha256')
    .update('sandi-lama::PMI_KOTA_SURAKARTA_WAREHOUSE_SALT_2026', 'utf8').digest('hex');
  users = [{ id_user: 'U1', username: 'admin', password_hash: legacy,
    nama_lengkap: 'Admin', role: 'ADMIN', jabatan: '', email: '', no_hp: '',
    status_aktif: 'AKTIF' }];
  const res = ctx.authenticateUser('admin', 'sandi-lama');
  assert.ok(res.token);
  assert.ok(users[0].password_hash.indexOf('v2$') === 0, users[0].password_hash);
  // login kedua memakai hash v2 hasil upgrade
  assert.ok(ctx.authenticateUser('admin', 'sandi-lama').token);
});
ok('password pengguna baru minimal 8 karakter', () => {
  const login = ctx.authenticateUser('admin', 'sandi-lama');
  assert.throws(() => ctx.saveUserAccount(login.token, {
    username: 'baru', nama_lengkap: 'Baru', role: 'PETUGAS GUDANG', password: 'pendek7'
  }), /minimal 8 karakter/);
});

console.log('Backup jujur');
ok('backup berhasil mengembalikan nama file', () => {
  driveShouldFail = false;
  const res = ctx.createDatabaseBackup({ username: 'admin', role: 'ADMIN' });
  assert.strictEqual(res.success, true);
  assert.ok(res.backupName.indexOf('BACKUP_DB_GUDANG') === 0);
});
ok('backup gagal melempar error dan tercatat BACKUP_GAGAL', () => {
  driveShouldFail = true;
  assert.throws(() => ctx.createDatabaseBackup({ username: 'admin', role: 'ADMIN' }),
    /Backup database gagal/);
  assert.ok(logs.includes('BACKUP_GAGAL'));
});
ok('router BACKUP_DATABASE gagal = success false, bukan klaim berhasil', () => {
  const login = ctx.authenticateUser('admin', 'sandi-lama');
  const res = ctx.processApiRequest({ action: 'BACKUP_DATABASE', token: login.token, payload: {} });
  assert.strictEqual(res.success, false);
  assert.ok(/gagal/i.test(res.message));
  driveShouldFail = false;
});

ok('doGet tanpa parameter menampilkan status API (GAS tanpa file HTML)', () => {
  const res = JSON.parse(ctx.doGet({ parameter: {} }).text);
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.status, 'ONLINE');
  assert.ok(!read('Code.gs').includes('createTemplateFromFile'));
});

console.log('Kerapian repo');
ok('frontend.html duplikat sudah dihapus, README & .gitignore ada', () => {
  assert.strictEqual(fs.existsSync(path.join(root, 'frontend.html')), false);
  assert.ok(read('README.md').includes('Gudang PB'));
  assert.ok(read('.gitignore').includes('dist/'));
  assert.ok(JSON.parse(read('package.json')).scripts.test.includes('tahap1'));
});
ok('tidak ada klaim backup sukses palsu tersisa', () => {
  assert.ok(!read('Database.gs').includes('BACKUP_SNAPSHOT'));
  assert.ok(read('Database.gs').includes('BACKUP_GAGAL'));
});

console.log('\nTAHAP 1: ' + passed + '/' + passed + ' tes lulus');
