# Reading Tracker - REST API Backend

Layanan *backend* RESTful API untuk aplikasi **Reading Tracker** yang menangani autentikasi pengguna, integrasi Google OAuth, pemulihan kata sandi berbasis token kriptografis, manajemen target baca tahunan, statistik membaca, export CSV, serta pengelolaan koleksi buku pada PostgreSQL.

> [!NOTE]
> **Status Proyek: API v1 (*Active Development*)**  
> Backend REST API v1 telah dilengkapi validasi ketat, isolasi sesi berbasis `tokenVersion`, statistik, export CSV, dan *pagination* berbasis header. Integrasi antarmuka frontend untuk fitur-fitur v1 baru (`/auth/me`, `/books/stats`, `/books/export`, dan kontrol *pagination*) dikembangkan secara bertahap pada repositori frontend.

- **Base URL Produksi:** `https://reading-tracker-api-8jpa.onrender.com`
- **Aplikasi Frontend:** [client-reading-tracker.vercel.app](https://client-reading-tracker.vercel.app)

---

## Fitur & Arsitektur Keamanan

- **Autentikasi JWT & Revokasi Sesi (`tokenVersion`):**
  - Verifikasi tanda tangan JWT (`HS256`) di `authMiddleware.js` disertai validasi `userId` dan pencocokan `tokenVersion` terbaru ke database pada setiap request terproteksi.
  - Sesi lama otomatis tidak berlaku saat password di-reset atau akun dihubungkan ke Google OAuth.
  - Token tidak valid atau kedaluwarsa mengembalikan **`401 Unauthorized`**.
- **Integrasi Google OAuth (`google-auth-library`):**
  - Verifikasi *ID Token* Google di sisi server (memastikan `aud` cocok dengan `GOOGLE_CLIENT_ID` dan `email_verified: true`).
  - Lookup memprioritaskan identitas stabil `googleId` (`sub`) dan mendukung *atomic account linking* yang otomatis menghapus password/token reset lama serta menaikkan `tokenVersion`.
- **Pemulihan Kata Sandi Aman (`crypto` & `nodemailer`):**
  - Token acak 32-byte (`crypto.randomBytes`) dikirim ke email pengguna via SMTP Gmail, sementara database hanya menyimpan hasil *hash* **SHA-256** (`@unique`).
  - Masa berlaku dibatasi **15 menit** dan dikonsumsi secara atomik (*one-time use*).
  - Pencegahan *email enumeration* dengan respons generik serta pengiriman email asinkron (dengan *cleanup* token bila pengiriman gagal dan sanitasi HTML pada `username`).
- **Validasi Input & Proteksi IDOR (`zod` v4):**
  - Validasi payload ketat di sisi server menggunakan **Zod v4** (rentang halaman, `rating` `1..5` atau `null`, `review` maks `2000` karakter, `coverUrl` terbatas ke `http://` / `https://`, dan `yearlyGoal` `1..1000` atau `null`).
  - Utilitas `parsePositiveIntId` menjaga batas integer **INT4** (`2147483647`) untuk menolak ID tidak valid atau *overflow* (`400 INVALID_ID`).
  - Verifikasi kepemilikan `userId` (`404 NOT_FOUND`) pada seluruh operasi baca, ubah progres, ulasan, dan hapus buku, serta *explicit `select`* + proteksi *mass assignment* pada `/auth/me`.
- **Penanganan Error, CORS & Health Check:**
  - *Global error handler* 4 argumen mengembalikan format seragam `{ message, code, details? }` (termasuk integrasi `err.issues` dari Zod v4).
  - Konfigurasi CORS mengekspos 6 header *pagination* dan `Content-Disposition` agar dapat dibaca aplikasi frontend lintas domain.
  - Endpoint `GET /health` melakukan *ping* ke PostgreSQL untuk memantau kesiapan layanan.
- **Integrasi Open Library & Export CSV Aman:**
  - Pencarian metadata buku via Open Library API (`GET /books/search`) dengan batas `timeout` dan *fallback* `'Unknown Author'`.
  - Export CSV (`GET /books/export`) menyertakan BOM UTF-8 (`\uFEFF`) agar terbaca rapi di Excel, header `X-Content-Type-Options: nosniff`, dan netralisasi awalan formula (`=`, `+`, `-`, `@`, `\t`, `\r`) untuk mencegah *CSV formula injection*.
- **Manajemen Data Relasional:** Relasi *one-to-many* antara `User` dan `Book` menggunakan Prisma ORM dan PostgreSQL (Neon) dengan *cascade delete* serta indeks komposit untuk kueri statistik dan filter.

---

## Teknologi yang Digunakan

- **Runtime & Framework:** Node.js, Express v5
- **Database & ORM:** PostgreSQL (Neon), Prisma ORM
- **Validasi & HTTP Client:** Zod v4, Axios (Open Library API)
- **Keamanan & Autentikasi:** `bcrypt`, `jsonwebtoken`, `google-auth-library`, `crypto` (Node.js native)
- **Layanan Email:** Nodemailer (SMTP Gmail)
- **Deployment:** Render

---

## Skema Database

- **`User`:** `id`, `email` (unique), `username` (unique), `password` (opsional untuk akun OAuth), `googleId` (unique), `tokenVersion` (revokasi sesi JWT), `resetToken` (unique, hash SHA-256), `resetTokenExpires`, `yearlyGoal` (opsional), `createdAt`, `updatedAt`.
- **`Book`:** `id`, `title`, `author`, `status` (`unread` / `reading` / `completed`), `coverUrl`, `startPage`, `endPage`, `currentPage`, `rating`, `review`, `startedAt`, `completedAt`, `userId`, `createdAt`, `updatedAt`.
- **Indeks Komposit:** Indeks pada `Book` untuk kombinasi `(userId, status)` dan `(userId, completedAt)` guna mempercepat filter koleksi dan agregasi statistik tahunan.

---

## Daftar Endpoint API v1

### Sistem

| Metode | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/health` | Memeriksa status server dan koneksi database PostgreSQL |

### Autentikasi & Profil (`/auth`)

| Metode | Endpoint | Auth | Deskripsi |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Publik | Mendaftarkan pengguna baru (`email`, `username`, `password`) |
| `POST` | `/auth/login` | Publik | Login manual (`username`, `password`) dan menerbitkan token JWT |
| `POST` | `/auth/google` | Publik | Verifikasi Google ID Token (*sign-in* / *sign-up* / *account linking*) |
| `POST` | `/auth/forgot-password` | Publik | Membuat token reset 15 menit dan mengirim tautan via email |
| `POST` | `/auth/reset-password/:token` | Publik | Memvalidasi token SHA-256, memperbarui password, dan menaikkan `tokenVersion` |
| `GET` | `/auth/me` | JWT | Mengambil profil aman pengguna aktif (`id`, `email`, `username`, `yearlyGoal`) |
| `PATCH` | `/auth/me` | JWT | Memperbarui `username` (3–50 karakter) dan/atau `yearlyGoal` (1–1000 atau `null`) |

### Koleksi Buku (`/books`) — *Memerlukan Header `Authorization: Bearer <token>`*

| Metode | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/books` | Mengambil koleksi buku milik pengguna aktif (mendukung query `page`, `limit`, `status`, `q`, `sortBy`, `order`) |
| `GET` | `/books/search` | Mencari metadata buku melalui Open Library API (`?title=...`, maks 200 karakter) |
| `GET` | `/books/stats` | Ringkasan status buku, total halaman, rata-rata rating (`rating > 0`), progres `yearlyGoal`, dan rekap bulanan (`?year=YYYY` UTC) |
| `GET` | `/books/export` | Mengunduh koleksi buku dalam format CSV (`?format=csv` & filter `?status=...` opsional) |
| `POST` | `/books` | Menambahkan buku baru (`title`, `author`, `startPage`, `endPage >= 1` & `> startPage`, `coverUrl` opsional) |
| `GET` | `/books/:id` | Mengambil detail satu buku milik pengguna aktif |
| `PUT` | `/books/:id/progress` | Memperbarui `currentPage` (`startPage..endPage`) dan menyesuaikan status (`unread` / `reading` / `completed`) secara otomatis |
| `PUT` | `/books/:id/review` | Memperbarui `rating` (`1..5` atau `null`) dan/atau `review` (maks 2000 karakter) secara parsial |
| `DELETE` | `/books/:id` | Menghapus buku dari koleksi pengguna aktif |

### Parameter & Header Pagination (`GET /books`)

- **Query opsional:** `page` (default `1`, maks `100000`), `limit` (default `20`, maks `100`), `status` (`unread` / `reading` / `completed`), `q` (pencarian judul/penulis, maks 200 karakter), `sortBy` (`id`, `title`, `author`, `currentPage`, `rating`, `startedAt`, `completedAt`), `order` (`asc` / `desc`).
- **Response Headers:** `X-Total-Count`, `X-Page`, `X-Limit`, `X-Total-Pages`, `X-Has-Next-Page`, dan `X-Has-Prev-Page`. Body respons tetap berupa array JSON agar kompatibel mundur dengan klien frontend yang ada.

### Format Respons Error

Seluruh error validasi, autentikasi, dan runtime v1 diseragamkan dengan struktur JSON berikut:

```json
{
  "message": "Pesan kesalahan yang mudah dibaca pengguna",
  "code": "VALIDATION_ERROR",
  "details": []
}
```

Beberapa kode status utama: `400` (`VALIDATION_ERROR`, `INVALID_ID`, `INVALID_BOOK_PAGES`), `401` (token hilang, tidak valid, kedaluwarsa, atau `tokenVersion` tidak cocok), `404` (`NOT_FOUND` untuk data tidak ada atau bukan milik pengguna), dan `409` (`CONFLICT`).

---

## Architecture Decisions & Trade-offs

### Keputusan 1: Autentikasi Hybrid (Email/Password + Google OAuth)

Untuk pencatatan baca pribadi pada satu perangkat, pendekatan *local-first* (misalnya `localStorage` atau `IndexedDB` dengan fitur *export/import* JSON) sebenarnya sudah memadai dan lebih sederhana. Arsitektur *multi-user* dengan autentikasi Hybrid dipertahankan karena tiga alasan:

1. **Sinkronisasi lintas perangkat & isolasi data:** Koleksi buku tersimpan per akun di PostgreSQL sehingga progres baca dapat diakses dari desktop maupun perangkat mobile tanpa mencampur data antar pengguna.
2. **Menghindari *rewrite* & regresi:** Alur autentikasi manual (*register*, *login*, *forgot-password*) dan Google OAuth sudah terimplementasi serta teruji.
3. **Penguasaan *security boundary* nyata:** Mengelola sistem Hybrid melatih penanganan skenario keamanan produksi, mulai dari verifikasi *ID Token* sisi server, *hashing* token reset, revokasi sesi `tokenVersion`, hingga pencegahan IDOR.

### Keputusan 2: Pagination Berbasis Header (`GET /books`)

Pada API v1, metadata *pagination* dikirim melalui header HTTP `X-*` sementara body JSON tetap berupa array. Tujuannya agar klien frontend yang sudah berjalan tidak langsung patah (*breaking change*) ketika backend dirilis, sekaligus menyiapkan kontrak yang bersih saat UI kontrol halaman ditambahkan nanti.

### Trade-off & Evaluasi (Jika Mulai dari Nol)

Menggabungkan dua metode autentikasi sejak awal menambah beban pemeliharaan dan permukaan serangan. Jika membangun ulang aplikasi serupa untuk skala MVP, opsi yang lebih pragmatis adalah:
- **Guest-First (*Progressive Auth*):** Izinkan pengguna langsung mencatat buku secara lokal tanpa login, lalu tawarkan login hanya saat membutuhkan sinkronisasi *cloud*.
- **OAuth-Only (Google Sign-In):** Menghilangkan kebutuhan memelihara *password hashing*, alur *forgot-password*, serta keterbatasan kuota dan konfigurasi SMTP Gmail (*App Password*).

Keterbatasan & backlog lanjutan yang sudah teridentifikasi:
- Token reset masih dikirim melalui parameter URL (`/auth/reset-password/:token`), yang pada sistem produksi ketat idealnya dipindahkan ke *request body* agar tidak ikut tercatat di *access log* server.
- Penyeragaman kecil pada endpoint lama `POST /auth/register` dan `POST /auth/login` (`trim()` username, status `409` untuk `P2002`, dan meneruskan `catch` ke *global error handler*).

---

## Menjalankan Proyek di Lokal

1. **Clone repositori ini:**
   ```bash
   git clone [https://github.com/fadilahfdn/reading-tracker.git](https://github.com/fadilahfdn/reading-tracker.git)
   cd reading-tracker
   ```

2. **Instal dependensi:**
   ```bash
   npm install
   ```

3. **Konfigurasi variabel lingkungan:**
   Salin file `.env.example` menjadi `.env` lalu sesuaikan nilainya (contoh di PowerShell: `Copy-Item .env.example .env`):
   ```env
   PORT=3000
   DATABASE_URL="postgresql://user:password@host/dbname?sslmode=require"
   JWT_SECRET="rahasia_jwt_anda"
   GOOGLE_CLIENT_ID="your_google_oauth_client_id.apps.googleusercontent.com"
   EMAIL_USER="emailpengirim@gmail.com"
   EMAIL_PASS="16digitapppasswordgmail"
   FRONTEND_URL="http://localhost:5173"
   ```

4. **Terapkan migrasi & generate Prisma Client:**
   ```bash
   npx prisma migrate deploy
   npx prisma generate
   ```
   *(Gunakan `npx prisma migrate dev` hanya di branch database pengembangan saat membuat perubahan skema baru.)*

5. **Jalankan server:**
   ```bash
   npm run dev
   ```