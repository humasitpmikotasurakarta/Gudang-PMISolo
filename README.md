# Gudang PB — PMI Kota Surakarta

Sistem Informasi Manajemen Stok Gudang Penanggulangan Bencana (PB)
Palang Merah Indonesia Kota Surakarta.

- **Situs:** https://gudangpb-pmisolo.vercel.app/
- **Frontend:** HTML/CSS/JS statis di Vercel, di-bundle dari file modular
  `Index.html`, `CSS.html`, `Components.html`, `JavaScript.html`.
- **Backend:** Google Apps Script (`*.gs`) sebagai REST API POST,
  database Google Spreadsheet 10 sheet.

Fitur: dashboard stok, master barang & donor, transaksi masuk (GRN) dan
keluar/distribusi (GDN) dengan validasi stok server, kartu stok, stock
opname dengan persetujuan Admin, monitoring kedaluwarsa, 12 laporan,
import Excel Stock Report, manajemen pengguna 3 role
(ADMIN / PETUGAS GUDANG / PIMPINAN), log aktivitas, dan backup database
ke Google Drive.

## Struktur file

| File | Isi |
| --- | --- |
| `Code.gs` | Entry point `doGet`/`doPost`, router API `processApiRequest` |
| `Auth.gs` | Login, sesi token (kedaluwarsa 6 jam), RBAC server, CRUD pengguna |
| `Config.gs` | Konfigurasi, skema 10 sheet, matriks permission |
| `Database.gs` | Engine Spreadsheet, setup, seeding, backup |
| `Barang.gs` / `Transaksi.gs` / `StockOpname.gs` / `Dashboard.gs` / `Laporan.gs` | Logika modul |
| `Utils.gs` | Hash password v2 (salt per-user + iterasi), tanggal, upload Drive, lock |
| `Index.html` / `CSS.html` / `Components.html` / `JavaScript.html` | Frontend modular (sumber kebenaran tampilan) |
| `build-vercel.js` | Bundle frontend modular menjadi `dist/index.html` + `Preview_Lokal_PMI_Surakarta.html` |
| `Preview_Lokal_PMI_Surakarta.html` | Hasil bundle, **jangan edit manual** — regenerasi dengan `npm run build` |
| `tests/` | Tes regresi Node (`npm test`), mock GAS, tanpa menyentuh data produksi |

## Pengembangan

```bash
npm test        # tes regresi Tahap 0 + Tahap 1 + Tahap 2
npm run build   # bundle frontend ke dist/ dan Preview_Lokal
```

## Deploy

1. **Frontend:** push ke `main`, Vercel otomatis build & deploy.
   URL backend diganti lewat environment variable `GAS_WEB_APP_URL`
   di Vercel lalu redeploy (tidak bisa diganti dari browser).
2. **Backend:** salin hanya file `*.gs` yang berubah ke editor Google
   Apps Script (file HTML hanya di GitHub/Vercel, tidak masuk GAS),
   lalu **Deploy → Manage deployments →
   Edit deployment aktif → Version: New version**. Jangan membuat
   New deployment karena URL berubah dan situs tetap memakai backend lama.

Instalasi baru dan setup awal: lihat
[PANDUAN_INSTALASI_DAN_DEPLOYMENT.md](PANDUAN_INSTALASI_DAN_DEPLOYMENT.md)
dan [PANDUAN_VERCEL_GAS.md](PANDUAN_VERCEL_GAS.md).
Password Admin awal diisi pemilik lewat Script Properties
`INITIAL_ADMIN_PASSWORD`; tidak ada password bawaan di repo ini.

## Keamanan & backup

- Reset password, ganti username/role, atau menonaktifkan akun mencabut
  sesi lama pengguna tersebut. Admin aktif terakhir tidak bisa
  dinonaktifkan atau diturunkan role-nya.
- Backup otomatis harian (02.00) dapat diaktifkan Admin dari menu
  Pengaturan; retensi 30 file backup terbaru di folder Drive, sisanya
  dipindah ke sampah Drive.
