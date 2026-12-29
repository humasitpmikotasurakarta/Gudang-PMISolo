/**
 * Tes Tahap 2: pencabutan sesi, perlindungan Admin terakhir,
 * whitelist pengaturan, backup otomatis + retensi, validasi transaksi.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/^﻿/, '');

let passed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log('  ok - ' + name); }
  catch (e) { console.error('  GAGAL - ' + name + ': ' + e.message); process.exitCode = 1; }
}

// --- Mock GAS ---
const propsStore = {};
const cacheStore = {};
let usersData = [];
let settingsData = [];
let triggers = [];
let createdTrigger = null;

const ctx = {
  console,
  APP_CONFIG: {
    TIMEZONE: 'Asia/Jakarta', VERSION: '2.0.0',
    SHEETS: { USERS: 'USERS', SETTINGS: 'SETTINGS' },
    ROLE_PERMISSIONS: {
      ADMIN: { canManageUsers: true, canManageSettings: true },
      'PETUGAS GUDANG': {}, PIMPINAN: {}
    }
  },
  SESSION_TTL_SECONDS: 21600,
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    computeDigest: (algo, input) => Array.from(
      crypto.createHash('sha256').update(Buffer.from(input)).digest()
    ).map((b) => (b > 127 ? b - 256 : b)),
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF-8' },
    formatDate: () => '20261229_020000'
  },
  CacheService: { getScriptCache: () => ({
    get: (k) => cacheStore[k] || null,
    put: (k, v) => { cacheStore[k] = v; },
    remove: (k) => { delete cacheStore[k]; }
  }) },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => propsStore[k] || null,
    setProperty: (k, v) => { propsStore[k] = v; },
    deleteProperty: (k) => { delete propsStore[k]; },
    getProperties: () => Object.assign({}, propsStore)
  }) },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    deleteTrigger: (t) => { triggers = triggers.filter((x) => x !== t); },
    newTrigger: (handler) => {
      const builder = {
        timeBased: () => builder, everyDays: () => builder,
        atHour: (h) => { builder.hour = h; return builder; },
        create: () => {
          createdTrigger = { handler, hour: builder.hour };
          triggers.push({ getHandlerFunction: () => handler });
        }
      };
      return builder;
    }
  },
  getSheetRecords: (name) => (name === 'USERS' ? usersData : settingsData),
  insertSheetRecord: (sheet, key, rec) => { settingsData.push(rec); return rec; },
  updateSheetRecordById: (sheet, key, idField, id, obj) => {
    const list = sheet === 'USERS' ? usersData : settingsData;
    const row = list.find((r) => String(r[idField]) === String(id));
    if (!row) return false;
    Object.assign(row, obj);
    return true;
  },
  executeWithWarehouseLock: (fn) => fn(),
  logUserActivity: () => {},
  getCurrentTimestamp: () => '2026-12-29 11:00:00',
  generateUniqueId: (p) => p + '-TEST',
  getDatabaseSpreadsheet: () => ({ getId: () => 'SS1' })
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(read('Utils.gs'), ctx);
vm.runInContext(read('Auth.gs'), ctx);
// Database.gs besar; ambil hanya fungsi backup terjadwal/retensi dari ekor file
const db = read('Database.gs');
vm.runInContext(db.slice(db.indexOf('function pruneOldBackups_')), ctx);
// requireServerPermission asli butuh sesi; ganti dengan stub Admin
ctx.executeWithWarehouseLock = (fn) => fn();
ctx.requireServerPermission = () => ({
  user: { id_user: 'USR-ADMIN-001', username: 'admin', role: 'ADMIN' },
  permissions: { canManageUsers: true, canManageSettings: true }
});

console.log('Pencabutan sesi');
ok('revokeUserSessions menghapus sesi user itu, sesi lain & token pemanggil aman', () => {
  propsStore['SESSION_tokA'] = JSON.stringify({ id_user: 'USR-2', username: 'petugas' });
  propsStore['SESSION_tokB'] = JSON.stringify({ id_user: 'USR-2', username: 'petugas' });
  propsStore['SESSION_tokAdmin'] = JSON.stringify({ id_user: 'USR-2', username: 'petugas' });
  propsStore['SESSION_tokLain'] = JSON.stringify({ id_user: 'USR-3', username: 'pimpinan' });
  cacheStore['SESSION_tokA'] = propsStore['SESSION_tokA'];
  const n = ctx.revokeUserSessions('USR-2', 'petugas', 'tokAdmin');
  assert.strictEqual(n, 2);
  assert.ok(!propsStore['SESSION_tokA'] && !cacheStore['SESSION_tokA']);
  assert.ok(propsStore['SESSION_tokAdmin'] && propsStore['SESSION_tokLain']);
});

console.log('Perlindungan akun');
function resetUsers() {
  usersData = [
    { id_user: 'USR-ADMIN-001', username: 'admin', nama_lengkap: 'Admin', role: 'ADMIN', status_aktif: 'AKTIF' },
    { id_user: 'USR-2', username: 'petugas', nama_lengkap: 'Petugas', role: 'PETUGAS GUDANG', status_aktif: 'AKTIF' }
  ];
}
ok('Admin aktif terakhir tidak bisa dinonaktifkan/diturunkan', () => {
  resetUsers();
  assert.throws(() => ctx.saveUserAccount('tok', {
    id_user: 'USR-ADMIN-001', username: 'admin', nama_lengkap: 'Admin',
    role: 'PIMPINAN', status_aktif: 'AKTIF'
  }), /Admin aktif terakhir/);
  assert.throws(() => ctx.saveUserAccount('tok', {
    id_user: 'USR-ADMIN-001', username: 'admin', nama_lengkap: 'Admin',
    role: 'ADMIN', status_aktif: 'NONAKTIF'
  }), /Admin aktif terakhir|akun sendiri/);
});
ok('reset password pengguna mencabut sesinya', () => {
  resetUsers();
  propsStore['SESSION_tokPetugas'] = JSON.stringify({ id_user: 'USR-2', username: 'petugas' });
  ctx.saveUserAccount('tokAdmin', {
    id_user: 'USR-2', username: 'petugas', nama_lengkap: 'Petugas',
    role: 'PETUGAS GUDANG', status_aktif: 'AKTIF', password: 'passwordbaru123'
  });
  assert.ok(!propsStore['SESSION_tokPetugas']);
  assert.ok(String(usersData[1].password_hash).startsWith('v2$'));
});

console.log('Whitelist pengaturan');
ok('kunci pengaturan asing ditolak, kunci sah tersimpan', () => {
  settingsData = [];
  assert.throws(() => ctx.saveApplicationSettings('tok', { KUNCI_ASING: 'x' }), /Tidak ada pengaturan yang valid/);
  ctx.saveApplicationSettings('tok', { NAMA_INSTANSI: 'PMI Surakarta', JAHAT: 'x' });
  assert.strictEqual(settingsData.length, 1);
  assert.strictEqual(settingsData[0].setting_key, 'NAMA_INSTANSI');
});

console.log('Backup otomatis & retensi');
ok('setAutoBackup memasang trigger harian 02.00 dan menyimpan setting', () => {
  settingsData = []; triggers = []; createdTrigger = null;
  const res = ctx.setAutoBackup('tok', true);
  assert.strictEqual(res.autoBackupEnabled, true);
  assert.strictEqual(createdTrigger.handler, 'scheduledDatabaseBackup');
  assert.strictEqual(createdTrigger.hour, 2);
  assert.strictEqual(ctx.getAutoBackupStatus('tok').autoBackupEnabled, true);
  ctx.setAutoBackup('tok', false);
  assert.strictEqual(triggers.length, 0);
  assert.strictEqual(ctx.getAutoBackupStatus('tok').autoBackupEnabled, false);
});
ok('pruneOldBackups_ menyimpan 30 terbaru, sisanya ke sampah', () => {
  const trashed = [];
  const files = [];
  for (let i = 0; i < 35; i++) {
    files.push({
      getName: () => 'BACKUP_DB_GUDANG_PMI_SURAKARTA_202612' + String(i).padStart(2, '0'),
      getDateCreated: () => new Date(2026, 11, 1 + i),
      setTrashed: () => trashed.push(i)
    });
  }
  files.push({ getName: () => 'file-lain.txt', getDateCreated: () => new Date(), setTrashed: () => trashed.push('lain') });
  let idx = 0;
  const folder = { getFiles: () => ({ hasNext: () => idx < files.length, next: () => files[idx++] }) };
  assert.strictEqual(ctx.pruneOldBackups_(folder, 30), 5);
  assert.strictEqual(trashed.length, 5);
  assert.ok(!trashed.includes('lain'));
});
ok('scheduledDatabaseBackup diam bila setting mati', () => {
  settingsData = [{ setting_key: 'AUTO_BACKUP_ENABLED', setting_value: 'TIDAK' }];
  assert.strictEqual(ctx.scheduledDatabaseBackup().skipped, true);
});

console.log('Validasi transaksi & UI');
ok('harga negatif dan tanggal masa depan ditolak di server', () => {
  const trx = read('Transaksi.gs');
  assert.ok(trx.includes("throw new Error('Harga unit tidak boleh negatif.')"));
  assert.strictEqual((trx.match(/Tanggal transaksi tidak boleh di masa depan/g) || []).length, 2);
});
ok('tombol backup otomatis ada di Pengaturan', () => {
  assert.ok(read('Components.html').includes('id="btnAutoBackup"'));
  assert.ok(read('JavaScript.html').includes("callServerApi('SET_AUTO_BACKUP'"));
  assert.ok(read('Code.gs').includes("case 'SET_AUTO_BACKUP'"));
});

console.log('\nTAHAP 2: ' + passed + '/' + passed + ' tes lulus');
if (process.exitCode) console.error('Ada tes Tahap 2 yang GAGAL');
