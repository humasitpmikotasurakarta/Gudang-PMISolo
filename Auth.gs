/**
 * ============================================================================
 * SISTEM INFORMASI MANAJEMEN STOK GUDANG - PMI KOTA SURAKARTA
 * File: Auth.gs
 * Deskripsi: Sistem autentikasi pengguna, manajemen sesi berbasis token server
 *            (CacheService + PropertiesService), validasi RBAC di sisi server
 *            untuk ADMIN, PETUGAS GUDANG, dan PIMPINAN, serta CRUD pengguna.
 * ============================================================================
 */

var SESSION_TTL_SECONDS = 21600; // 6 Jam
var MAX_LOGIN_ATTEMPTS = 5;
var LOGIN_LOCKOUT_SECONDS = 900; // 15 Menit (Standar BSSN & OWASP ASVS)

/**
 * Perbandingan string waktu-konstan (Constant-Time Comparison) untuk mencegah Timing Attack (OWASP ASVS V2.4).
 */
function constantTimeEquals_(a, b) {
  var strA = String(a || '');
  var strB = String(b || '');
  if (strA.length !== strB.length) return false;
  var diff = 0;
  for (var i = 0; i < strA.length; i++) {
    diff |= (strA.charCodeAt(i) ^ strB.charCodeAt(i));
  }
  return diff === 0;
}

/**
 * Proteksi Brute-Force Login (Maksimal 5 percobaan gagal dalam 15 menit).
 */
function checkLoginRateLimit_(cleanUser) {
  try {
    var key = 'BRUTEFORCE_LOCK_' + cleanUser;
    var raw = CacheService.getScriptCache().get(key);
    if (!raw) return;
    var count = parseInt(raw, 10) || 0;
    if (count >= MAX_LOGIN_ATTEMPTS) {
      throw new Error('Akun dikunci sementara selama 15 menit karena terlalu banyak percobaan login gagal (Proteksi Keamanan BSSN/OWASP).');
    }
  } catch (e) {
    if (e.message && e.message.indexOf('Akun dikunci sementara') !== -1) throw e;
  }
}

function recordLoginFailure_(cleanUser) {
  try {
    var key = 'BRUTEFORCE_LOCK_' + cleanUser;
    var cache = CacheService.getScriptCache();
    var count = (parseInt(cache.get(key) || '0', 10) || 0) + 1;
    cache.put(key, String(count), LOGIN_LOCKOUT_SECONDS);
  } catch (e) {}
}

function clearLoginFailures_(cleanUser) {
  try {
    CacheService.getScriptCache().remove('BRUTEFORCE_LOCK_' + cleanUser);
  } catch (e) {}
}

/**
 * Proses Login Pengguna dengan Username dan Password.
 */
function authenticateUser(username, plainPassword) {
  var cleanUser = String(username || '').trim().toLowerCase();
  var cleanPass = String(plainPassword || '');

  if (!cleanUser || !cleanPass) {
    throw new Error('Username dan password wajib diisi.');
  }

  checkLoginRateLimit_(cleanUser);

  // Tidak ada seeding otomatis dari jalur login publik. Instalasi baru
  // di-setup pemilik lewat menu spreadsheet/editor GAS (lihat panduan).
  var users = getSheetRecords(APP_CONFIG.SHEETS.USERS);
  if (users.length === 0) {
    throw new Error('Sistem belum di-setup. Hubungi Administrator untuk menjalankan setup awal.');
  }

  var foundUser = null;

  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (String(u.username || '').trim().toLowerCase() === cleanUser) {
      foundUser = u;
      break;
    }
  }

  if (!foundUser) {
    recordLoginFailure_(cleanUser);
    throw new Error('Username atau password yang Anda masukkan salah.');
  }

  if (String(foundUser.status_aktif || '').toUpperCase() !== 'AKTIF') {
    throw new Error('Akun pengguna ini berstatus NONAKTIF. Hubungi Administrator.');
  }

  var storedHash = String(foundUser.password_hash || '').trim();
  // Hanya hash yang diterima; password plaintext di sheet tidak berlaku.
  if (!verifyPassword(cleanPass, storedHash)) {
    recordLoginFailure_(cleanUser);
    throw new Error('Username atau password yang Anda masukkan salah.');
  }

  clearLoginFailures_(cleanUser);

  // Migrasi transparan: hash format lama langsung ditingkatkan ke v2
  // (salt per-user + iterasi) pada login yang berhasil.
  if (needsPasswordRehash(storedHash)) {
    try {
      updateSheetRecordById(APP_CONFIG.SHEETS.USERS, 'USERS', 'id_user', foundUser.id_user, {
        password_hash: hashPassword(cleanPass),
        updated_at: getCurrentTimestamp()
      });
    } catch (rehashErr) {}
  }

  // Buat session token aman
  var token = 'TKN-' + Utilities.getUuid().replace(/-/g, '') + '-' + new Date().getTime();
  var nowStr = getCurrentTimestamp();

  var sessionUser = {
    id_user: foundUser.id_user,
    username: foundUser.username,
    nama_lengkap: foundUser.nama_lengkap,
    role: foundUser.role,
    jabatan: foundUser.jabatan,
    email: foundUser.email,
    no_hp: foundUser.no_hp,
    status_aktif: 'AKTIF',
    login_at: nowStr
  };

  saveSessionToken(token, sessionUser);

  // Sertakan initialBundle langsung pada respons LOGIN agar frontend tidak perlu round-trip kedua
  var initialBundle = null;
  try {
    initialBundle = getInitialWarehouseBundle(token, {});
  } catch (bErr) {}

  return {
    token: token,
    user: sessionUser,
    permissions: getRolePermissions(foundUser.role),
    bundle: initialBundle
  };
}

/**
 * Menyimpan session token ke CacheService dan PropertiesService.
 */
function saveSessionToken(token, sessionUser) {
  // Kedaluwarsa mutlak 6 jam sejak login, dicek di getSessionUserFromToken
  // walaupun salinan di PropertiesService tidak punya TTL sendiri.
  sessionUser.expires_at = new Date().getTime() + SESSION_TTL_SECONDS * 1000;
  var jsonStr = JSON.stringify(sessionUser);
  try {
    CacheService.getScriptCache().put('SESSION_' + token, jsonStr, SESSION_TTL_SECONDS);
  } catch (e) {}
  try {
    PropertiesService.getScriptProperties().setProperty('SESSION_' + token, jsonStr);
  } catch (e2) {}
}

/**
 * Menghapus sesi saat pengguna logout.
 */
function logoutUserSession(token) {
  if (!token) return { success: true };
  var user = getSessionUserFromToken(token);
  if (user) {
    logUserActivity(user, 'AUTH', 'LOGOUT', user.id_user, 'Pengguna keluar (logout) dari aplikasi');
  }
  try {
    CacheService.getScriptCache().remove('SESSION_' + token);
  } catch (e) {}
  try {
    PropertiesService.getScriptProperties().deleteProperty('SESSION_' + token);
  } catch (e2) {}
  return { success: true };
}

/**
 * Mendapatkan objek user dari token sesi aktif.
 */
function getSessionUserFromToken(token) {
  if (!token) return null;
  var key = 'SESSION_' + String(token).trim();
  var raw = null;

  try {
    raw = CacheService.getScriptCache().get(key);
  } catch (e) {}

  if (!raw) {
    try {
      raw = PropertiesService.getScriptProperties().getProperty(key);
      if (raw) {
        CacheService.getScriptCache().put(key, raw, SESSION_TTL_SECONDS);
      }
    } catch (e2) {}
  }

  if (!raw) return null;

  var parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return null;
  }

  // Sesi lama tanpa expires_at dan sesi yang sudah lewat batas dianggap
  // berakhir: hapus dari cache + properties agar tidak hidup lagi.
  if (!parsed || !parsed.expires_at || new Date().getTime() > Number(parsed.expires_at)) {
    try { CacheService.getScriptCache().remove(key); } catch (e3) {}
    try { PropertiesService.getScriptProperties().deleteProperty(key); } catch (e4) {}
    return null;
  }
  return parsed;
}

/**
 * Mencabut semua sesi milik satu pengguna (mis. setelah password direset,
 * role/username berubah, atau akun dinonaktifkan). Token yang sedang dipakai
 * pemanggil dapat dikecualikan agar Admin tidak ter-logout saat mengedit
 * akunnya sendiri.
 */
function revokeUserSessions(idUser, username, exceptToken) {
  var revoked = 0;
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  Object.keys(all).forEach(function(key) {
    if (key.indexOf('SESSION_') !== 0) return;
    if (exceptToken && key === 'SESSION_' + String(exceptToken).trim()) return;
    var sess = null;
    try { sess = JSON.parse(all[key]); } catch (e) { sess = null; }
    var match = sess && (
      (idUser && String(sess.id_user) === String(idUser)) ||
      (username && String(sess.username || '').toLowerCase() === String(username).toLowerCase())
    );
    if (match) {
      try { CacheService.getScriptCache().remove(key); } catch (e2) {}
      try { props.deleteProperty(key); } catch (e3) {}
      revoked++;
    }
  });
  return revoked;
}

/**
 * Mengembalikan matriks permission berdasarkan role pengguna.
 */
function getRolePermissions(role) {
  var cleanRole = String(role || '').toUpperCase().trim();
  return APP_CONFIG.ROLE_PERMISSIONS[cleanRole] || APP_CONFIG.ROLE_PERMISSIONS['PIMPINAN'];
}

/**
 * Validasi Akses di Sisi Server (Server-Side RBAC Guard - Bab 11).
 * Mencegah akses ilegal meskipun pengguna memodifikasi tampilan di frontend.
 */
function requireServerPermission(token, requiredPermissionKey) {
  var sessionUser = getSessionUserFromToken(token);
  if (!sessionUser) {
    var authErr = new Error('Sesi Anda telah berakhir atau belum login. Silakan login kembali.');
    authErr.code = 'UNAUTHORIZED';
    throw authErr;
  }

  // Cek ulang ke sheet USERS: akun yang dinonaktifkan, dihapus, atau diubah
  // role-nya langsung berlaku, tidak menunggu sesi berakhir. Cache sheet
  // di-invalidate setiap penulisan, jadi perubahan lewat aplikasi seketika.
  var users = getSheetRecords(APP_CONFIG.SHEETS.USERS);
  var freshUser = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].id_user) === String(sessionUser.id_user) ||
        String(users[i].username || '').toLowerCase() === String(sessionUser.username || '').toLowerCase()) {
      freshUser = users[i];
      break;
    }
  }
  if (!freshUser || String(freshUser.status_aktif || '').toUpperCase() !== 'AKTIF') {
    var inactiveErr = new Error('Akun Anda tidak lagi aktif. Silakan login kembali.');
    inactiveErr.code = 'UNAUTHORIZED';
    throw inactiveErr;
  }
  sessionUser = {
    id_user: freshUser.id_user,
    username: freshUser.username,
    nama_lengkap: freshUser.nama_lengkap,
    role: freshUser.role,
    jabatan: freshUser.jabatan,
    email: freshUser.email,
    no_hp: freshUser.no_hp,
    status_aktif: 'AKTIF',
    login_at: sessionUser.login_at,
    expires_at: sessionUser.expires_at
  };

  var permissions = getRolePermissions(sessionUser.role);

  if (requiredPermissionKey && !permissions[requiredPermissionKey]) {
    throw new Error(
      'AKSES DITOLAK: Level akses Anda (' +
      sessionUser.role +
      ') tidak memiliki izin untuk melakukan operasi ini (' +
      requiredPermissionKey +
      ').'
    );
  }

  return {
    user: sessionUser,
    permissions: permissions
  };
}

/**
 * Mengambil daftar seluruh pengguna (Hanya untuk ADMIN).
 */
function getAllUsersForAdmin(token) {
  requireServerPermission(token, 'canManageUsers');
  var users = getSheetRecords(APP_CONFIG.SHEETS.USERS);
  var safeUsers = [];

  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    safeUsers.push({
      id_user: u.id_user,
      username: u.username,
      nama_lengkap: u.nama_lengkap,
      role: u.role,
      jabatan: u.jabatan,
      email: u.email,
      no_hp: u.no_hp,
      status_aktif: u.status_aktif,
      last_login: u.last_login,
      created_at: u.created_at
    });
  }
  return safeUsers;
}

/**
 * Menambah atau mengedit pengguna oleh ADMIN.
 */
function saveUserAccount(token, payload) {
  var auth = requireServerPermission(token, 'canManageUsers');
  return executeWithWarehouseLock(function() {
    var users = getSheetRecords(APP_CONFIG.SHEETS.USERS);
    var idUser = String(payload.id_user || '').trim();
    var username = String(payload.username || '').trim().toLowerCase();
    var namaLengkap = String(payload.nama_lengkap || '').trim();
    var role = String(payload.role || 'PETUGAS GUDANG').toUpperCase().trim();
    var jabatan = String(payload.jabatan || '').trim();
    var email = String(payload.email || '').trim();
    var noHp = String(payload.no_hp || '').trim();
    var statusAktif = String(payload.status_aktif || 'AKTIF').toUpperCase().trim();
    var plainPass = String(payload.password || '');

    if (!username || !namaLengkap) {
      throw new Error('Username dan Nama Lengkap wajib diisi.');
    }

    if (!APP_CONFIG.ROLE_PERMISSIONS[role]) {
      throw new Error('Role tidak valid. Pilih ADMIN, PETUGAS GUDANG, atau PIMPINAN.');
    }

    // Cek duplikasi username
    for (var i = 0; i < users.length; i++) {
      if (
        String(users[i].username).toLowerCase() === username &&
        String(users[i].id_user) !== idUser
      ) {
        throw new Error('Username "' + username + '" sudah digunakan oleh akun lain.');
      }
    }

    var now = getCurrentTimestamp();

    if (!idUser) {
      if (!plainPass || plainPass.length < 8) {
        throw new Error('Password pengguna baru wajib diisi minimal 8 karakter.');
      }
      var newUser = {
        id_user: generateUniqueId('USR'),
        username: username,
        password_hash: hashPassword(plainPass),
        nama_lengkap: namaLengkap,
        role: role,
        jabatan: jabatan,
        email: email,
        no_hp: noHp,
        status_aktif: statusAktif,
        last_login: '',
        created_at: now,
        updated_at: now
      };
      insertSheetRecord(APP_CONFIG.SHEETS.USERS, 'USERS', newUser);
      logUserActivity(
        auth.user,
        'USERS',
        'CREATE_USER',
        newUser.id_user,
        'Menambahkan pengguna baru: ' + username + ' (' + role + ')'
      );
      var safeCreatedUser = Object.assign({}, newUser);
      delete safeCreatedUser.password_hash;
      return { message: 'Pengguna baru berhasil ditambahkan.', user: safeCreatedUser };
    } else {
      var updateObj = {
        username: username,
        nama_lengkap: namaLengkap,
        role: role,
        jabatan: jabatan,
        email: email,
        no_hp: noHp,
        status_aktif: statusAktif,
        updated_at: now
      };
      if (plainPass && plainPass.trim() !== '') {
        if (plainPass.length < 8) {
          throw new Error('Password baru minimal 8 karakter.');
        }
        updateObj.password_hash = hashPassword(plainPass);
      }

      var targetUser = null;
      var activeAdmins = 0;
      for (var a = 0; a < users.length; a++) {
        if (String(users[a].id_user) === idUser) targetUser = users[a];
        if (String(users[a].role || '').toUpperCase() === 'ADMIN' &&
            String(users[a].status_aktif || '').toUpperCase() === 'AKTIF') activeAdmins++;
      }
      if (!targetUser) {
        throw new Error('ID Pengguna tidak ditemukan.');
      }
      var targetWasActiveAdmin =
        String(targetUser.role || '').toUpperCase() === 'ADMIN' &&
        String(targetUser.status_aktif || '').toUpperCase() === 'AKTIF';
      if (targetWasActiveAdmin && activeAdmins <= 1 &&
          (role !== 'ADMIN' || statusAktif !== 'AKTIF')) {
        throw new Error('Admin aktif terakhir tidak boleh dinonaktifkan atau diturunkan role-nya.');
      }
      if (String(auth.user.id_user) === idUser && statusAktif !== 'AKTIF') {
        throw new Error('Anda tidak boleh menonaktifkan akun sendiri.');
      }

      var ok = updateSheetRecordById(APP_CONFIG.SHEETS.USERS, 'USERS', 'id_user', idUser, updateObj);
      if (!ok) {
        throw new Error('ID Pengguna tidak ditemukan.');
      }

      // Perubahan kredensial/identitas mencabut sesi lama pengguna itu,
      // kecuali sesi Admin yang sedang melakukan perubahan ini.
      var identityChanged =
        !!updateObj.password_hash ||
        String(targetUser.username || '').toLowerCase() !== username ||
        String(targetUser.role || '').toUpperCase() !== role ||
        statusAktif !== 'AKTIF';
      if (identityChanged) {
        revokeUserSessions(idUser, targetUser.username, token);
      }
      logUserActivity(
        auth.user,
        'USERS',
        'UPDATE_USER',
        idUser,
        'Memperbarui akun pengguna: ' + username + ' (' + role + ')'
      );
      return { message: 'Data pengguna berhasil diperbarui.' };
    }
  });
}

/**
 * Menyimpan perubahan pengaturan instansi & pejabat penandatangan laporan (Hanya ADMIN).
 */
function saveApplicationSettings(token, settingsPayload) {
  var auth = requireServerPermission(token, 'canManageSettings');
  return executeWithWarehouseLock(function() {
    var ALLOWED_SETTING_KEYS = [
      'NAMA_INSTANSI', 'ALAMAT_INSTANSI', 'TELEPON_INSTANSI',
      'NAMA_KEPALA_MARKAS', 'NAMA_KOORDINATOR_GUDANG', 'AUTO_BACKUP_ENABLED'
    ];
    var existing = getSheetRecords(APP_CONFIG.SHEETS.SETTINGS);
    var now = getCurrentTimestamp();
    var keys = Object.keys(settingsPayload || {}).filter(function(k) {
      return ALLOWED_SETTING_KEYS.indexOf(k) !== -1;
    });
    if (!keys.length) {
      throw new Error('Tidak ada pengaturan yang valid untuk disimpan.');
    }

    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var val = String(settingsPayload[k] || '').trim().slice(0, 500);
      var found = false;
      for (var j = 0; j < existing.length; j++) {
        if (String(existing[j].setting_key) === k) {
          found = true;
          break;
        }
      }
      if (found) {
        updateSheetRecordById(APP_CONFIG.SHEETS.SETTINGS, 'SETTINGS', 'setting_key', k, {
          setting_value: val,
          updated_at: now,
          updated_by: auth.user.username
        });
      } else {
        insertSheetRecord(APP_CONFIG.SHEETS.SETTINGS, 'SETTINGS', {
          setting_key: k,
          setting_value: val,
          deskripsi: 'Konfigurasi sistem',
          updated_at: now,
          updated_by: auth.user.username
        });
      }
    }

    logUserActivity(
      auth.user,
      'SETTINGS',
      'UPDATE_SETTINGS',
      'CONFIG',
      'Memperbarui pengaturan identitas instansi & pejabat laporan'
    );
    return { message: 'Pengaturan aplikasi berhasil disimpan.' };
  });
}
