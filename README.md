# Reading Tracker - REST API Backend

Layanan *backend* RESTful API untuk aplikasi **Reading Tracker** yang menangani autentikasi pengguna, integrasi Google OAuth, pemulihan kata sandi berbasis token kriptografis, serta pengelolaan data koleksi buku pada PostgreSQL.

> [!NOTE]
> **Status Proyek: Dalam Pengembangan Aktif (*Work in Progress*)**  
> Proyek ini masih terus dikembangkan secara bertahap. Struktur kode, skema database, maupun *endpoint* API dapat mengalami penyesuaian, perbaikan, atau penambahan fitur baru di masa mendatang.

- **Base URL Produksi:** `https://reading-tracker-api-8jpa.onrender.com`
- **Aplikasi Frontend:** [client-reading-tracker.vercel.app](https://client-reading-tracker.vercel.app)

---

## Fitur & Arsitektur Keamanan

- **Autentikasi Berbasis JWT:** Perlindungan rute koleksi buku menggunakan *JSON Web Token* dan *password hashing* dengan `bcrypt`.
- **Integrasi Google OAuth (`google-auth-library`):** Verifikasi *ID Token* dari Google di sisi server serta mekanisme *account linking* otomatis apabila email Google sudah terdaftar secara manual sebelumnya.
- **Pemulihan Kata Sandi Aman (`crypto` & `nodemailer`):**
  - Token acak 32-byte (`crypto.randomBytes`) dikirim ke email pengguna via SMTP Gmail, sementara database hanya menyimpan hasil *hash* **SHA-256**.
  - Masa berlaku token dibatasi **15 menit** dan otomatis dihapus setelah digunakan (*one-time use*).
  - Pencegahan *email enumeration* dengan respons generik pada endpoint permintaan reset.
- **Manajemen Data Relasional:** Relasi *one-to-many* antara `User` dan `Book` menggunakan Prisma ORM dan PostgreSQL (Neon) dengan *cascade delete*.

---

## Teknologi yang Digunakan

- **Runtime & Framework:** Node.js, Express v5
- **Database & ORM:** PostgreSQL (Neon), Prisma ORM
- **Keamanan & Autentikasi:** `bcrypt`, `jsonwebtoken`, `google-auth-library`, `crypto` (Node.js native)
- **Layanan Email:** Nodemailer (SMTP Gmail)
- **Deployment:** Render

---

## Skema Database

- **`User`:** `id`, `email` (unique), `username` (unique), `password` (opsional untuk akun OAuth), `googleId` (unique), `resetToken`, `resetTokenExpires`, `createdAt`, `updatedAt`.
- **`Book`:** `id`, `title`, `author`, `status` (`unread` / `reading` / `completed`), `coverUrl`, `startPage`, `endPage`, `currentPage`, `rating`, `review`, `startedAt`, `completedAt`, `userId`, `createdAt`, `updatedAt`.

---

## Daftar Endpoint Utama

### Autentikasi (`/auth`)

| Metode | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `POST` | `/auth/register` | Mendaftarkan pengguna baru dengan email, username, dan password |
| `POST` | `/auth/login` | Autentikasi pengguna manual dan menerbitkan token JWT |
| `POST` | `/auth/google` | Verifikasi Google ID Token (*sign-in* / *sign-up* / *account linking*) |
| `POST` | `/auth/forgot-password` | Membuat token reset berbatas 15 menit dan mengirim tautan via email |
| `POST` | `/auth/reset-password/:token` | Memvalidasi token SHA-256 dan memperbarui password baru |

### Koleksi Buku (`/books`) — *Memerlukan Header `Authorization: Bearer <token>`*

| Metode | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/books` | Mengambil seluruh daftar buku milik pengguna yang sedang login |
| `POST` | `/books` | Menambahkan buku baru ke koleksi pengguna |
| `PUT` | `/books/:id` | Memperbarui data buku, status baca, progres halaman, rating, atau ulasan |
| `DELETE` | `/books/:id` | Menghapus buku dari koleksi pengguna |

---

## Architecture Decisions & Trade-offs

### Keputusan: Autentikasi Hybrid (Email/Password + Google OAuth)

Untuk kebutuhan pencatatan baca pribadi pada satu perangkat, pendekatan *local-first* (misalnya `localStorage` atau `IndexedDB` dengan fitur *export/import* JSON) sebenarnya sudah memadai dan lebih sederhana.

Arsitektur *multi-user* dengan autentikasi Hybrid pada proyek ini dipertahankan karena tiga alasan:

1. **Sinkronisasi lintas perangkat & isolasi data:** Koleksi buku tersimpan per akun di PostgreSQL sehingga progres baca dapat diakses dari desktop maupun perangkat mobile tanpa mencampur data antar pengguna.
2. **Menghindari *rewrite* & regresi:** Alur autentikasi manual (*register*, *login*, *forgot-password*) dan Google OAuth sudah terimplementasi serta teruji. Membongkar salah satunya justru berisiko memicu regresi tanpa memberi nilai baru bagi pengguna.
3. **Penguasaan *security boundary* nyata:** Mengelola sistem Hybrid melatih penanganan skenario keamanan produksi, mulai dari verifikasi *ID Token* sisi server, *hashing* token reset, hingga isolasi data antar pengguna.

### Trade-off & Evaluasi (Jika Mulai dari Nol)

Menggabungkan dua metode autentikasi sejak awal menambah beban pemeliharaan dan permukaan serangan. Jika membangun ulang aplikasi serupa untuk skala MVP, opsi yang lebih pragmatis adalah:
- **Guest-First (*Progressive Auth*):** Izinkan pengguna langsung mencatat buku secara lokal tanpa login, lalu tawarkan login hanya saat mereka butuh sinkronisasi *cloud*.
- **OAuth-Only (Google Sign-In):** Menghilangkan kebutuhan memelihara *password hashing*, alur *forgot-password*, serta keterbatasan kuota dan konfigurasi SMTP Gmail (*App Password*) di tahap awal.

Keterbatasan skala MVP lain yang disadari dan dicatat untuk iterasi lanjutan:
- `GET /books` belum menggunakan *pagination* (masih cukup untuk koleksi pribadi berukuran kecil).
- Token reset masih dikirim melalui parameter URL (`/auth/reset-password/:token`), yang pada sistem produksi ketat idealnya dipindahkan ke *request body* agar tidak ikut tercatat di *access log* server.

## Menjalankan Proyek di Lokal

1. **Clone repositori ini:**
   ```bash
   git clone https://github.com/fadilahfdn/reading-tracker.git
   ```

2. **Instal dependensi:**
   ```bash
   npm install
   ```

3. **Konfigurasi variabel lingkungan:**
   Buat file `.env` di folder akar proyek:
   ```env
   PORT=5000
   DATABASE_URL="postgresql://user:password@host/dbname?sslmode=require"
   JWT_SECRET="rahasia_jwt_anda"
   GOOGLE_CLIENT_ID="your_google_oauth_client_id.apps.googleusercontent.com"
   EMAIL_USER="emailpengirim@gmail.com"
   EMAIL_PASS="16digitapppasswordgmail"
   FRONTEND_URL="http://localhost:5173"
   ```

4. **Sinkronisasi skema database Prisma:**
   ```bash
   npx prisma db push
   npx prisma generate
   ```

5. **Jalankan server:**
   ```bash
   npm run dev
   ```