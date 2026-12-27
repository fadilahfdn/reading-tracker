const prisma = require('../config/db');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const { z } = require('zod');

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID?.trim();
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://client-reading-tracker.vercel.app';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);
const JWT_SECRET = process.env.JWT_SECRET?.trim();
if (!JWT_SECRET) {
    throw new Error("FATAL: JWT_SECRET belum dikonfigurasi di environment variables!");
}

// konfigurasi pengirim email via SMTP Gmail
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

// Hash dummy sekali saat server menyala untuk menyamakan waktu respons login
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

// Mencegah injeksi HTML dari username pada template email
const escapeHtml = (str) => String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const register = async (req, res) => {
    const { email, username, password } = req.body || {};

    if (
    typeof email !== 'string' || !email.trim() ||
    typeof username !== 'string' || !username.trim() ||
    typeof password !== 'string' || !password
    ) {
        return res.status(400).json({ message: "Email, username, dan password wajib diisi!" });
    }

    const normalizedEmail = email.trim().toLowerCase();

    try {
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        const newUser = await prisma.user.create({
            data: { email: normalizedEmail, username, password: hashedPassword }
        });

        res.status(201).json({
            message: "User berhasil didaftarkan!",
            user: { id: newUser.id, email: newUser.email, username: newUser.username }
        });
    } catch (error) {
        if (error.code === 'P2002') {
            return res.status(400).json({ message: "Email atau username sudah digunakan!" });
        }
        res.status(500).json({ error: "Gagal mendaftarkan user baru" });
    }
};

const login = async (req, res) => {
    const { username, password } = req.body || {};

    if (
        typeof username !== 'string' || !username.trim() ||
        typeof password !== 'string' || !password
    ) {
        return res.status(400).json({ message: "Username dan password wajib diisi!" });
    }

    try {
        const user = await prisma.user.findUnique({ where: { username } });

        // Selalu jalankan bcrypt.compare agar waktu respons seragam
        const targetHash = user?.password || DUMMY_HASH;
        const isPasswordValid = await bcrypt.compare(password, targetHash);

        if (!user || !user.password || !isPasswordValid) {
            return res.status(401).json({ message: "Username atau password salah!" });
        }

        const token = jwt.sign(
            { userId: user.id, username: user.username, tokenVersion: user.tokenVersion },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '1d' }
        );

        return res.json({ message: "Login berhasil!", token });
    } catch (error) {
        console.error("Login Error:", error);
        return res.status(500).json({ error: "Terjadi kesalahan pada sistem server" });
    }
};

const googleLogin = async (req, res) => {
    if (!GOOGLE_CLIENT_ID) {
        console.error("GOOGLE_CLIENT_ID belum dikonfigurasi!");
        return res.status(500).json({ message: "Konfigurasi autentikasi Google belum siap." });
    }

    const { credential } = req.body || {};

    if (!credential || typeof credential !== 'string') {
        return res.status(400).json({ message: "Token Google tidak ditemukan!" });
    }

    // khusus verifikasi tanda tangan & klaim token ke Google (error -> 401)
    let payload;
    try {
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: GOOGLE_CLIENT_ID
        });
        payload = ticket.getPayload();
    } catch (error) {
        console.error("Google Token Verification Error:", error);
        return res.status(401).json({ message: "Verifikasi akun Google gagal!" });
    }

    if (!payload) {
        return res.status(401).json({ message: "Payload token Google tidak valid!" });
    }

    const { sub: googleId, email, email_verified, aud } = payload;

    if (
        aud !== GOOGLE_CLIENT_ID ||
        typeof googleId !== 'string' ||
        !googleId ||
        typeof email !== 'string' ||
        !email ||
        email_verified !== true
    ) {
        return res.status(401).json({ message: "Token atau email Google belum terverifikasi!" });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // khusus operasi database Prisma & penerbitan JWT (error -> 409/500)
    try {
        // Prioritaskan lookup via identitas stabil Google (sub / googleId)
        let user = await prisma.user.findUnique({ where: { googleId } });

        if (!user) {
            // Fallback cek email yang sudah dinormalisasi untuk registrasi baru / linking
            const existingByEmail = await prisma.user.findUnique({
                where: { email: normalizedEmail }
            });

            if (existingByEmail) {
                // Cegah masuk ke akun yang sudah terikat ke Google ID (sub) berbeda
                if (existingByEmail.googleId && existingByEmail.googleId !== googleId) {
                    return res.status(409).json({
                        message: "Email ini sudah terhubung dengan akun Google lain."
                    });
                }

                // Atomic linking: hanya jalan jika googleId masih null
                const linkResult = await prisma.user.updateMany({
                    where: {
                        id: existingByEmail.id,
                        googleId: null
                    },
                    data: {
                        googleId,
                        password: null,
                        resetToken: null,
                        resetTokenExpires: null,
                        tokenVersion: { increment: 1 }
                    }
                });

                if (linkResult.count === 0) {
                    const latestUser = await prisma.user.findUnique({
                        where: { id: existingByEmail.id }
                    });

                    if (latestUser && latestUser.googleId === googleId) {
                        user = latestUser;
                    } else {
                        return res.status(409).json({
                            message: "Email ini sudah terhubung dengan akun Google lain."
                        });
                    }
                } else {
                    user = await prisma.user.findUnique({
                        where: { id: existingByEmail.id }
                    });
                }

                if (!user) {
                    return res.status(401).json({ message: "Akun tidak ditemukan. Silakan coba lagi." });
                }
            } else {
                const baseUsername = normalizedEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '') || 'user';
                const randomSuffix = Math.floor(1000 + Math.random() * 9000);
                const generatedUsername = `${baseUsername}_${randomSuffix}`;

                user = await prisma.user.create({
                    data: {
                        email: normalizedEmail,
                        username: generatedUsername,
                        googleId
                    }
                });
            }
        }

        // Terbitkan JWT lokal yang identik dengan login biasa
        const token = jwt.sign(
            { userId: user.id, username: user.username, tokenVersion: user.tokenVersion },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '1d' }
        );

        return res.json({ message: "Login Google berhasil!", token });
    } catch (error) {
        if (error?.code === 'P2002') {
            return res.status(409).json({ message: "Akun sedang diproses, silakan coba login kembali." });
        }
        console.error("Google Login DB/Server Error:", error);
        return res.status(500).json({ message: "Terjadi kesalahan pada server. Silakan coba lagi nanti." });
    }
};

const forgotPassword = async (req, res) => {
    const { email } = req.body || {};

    if (typeof email !== 'string' || !email.trim()) {
        return res.status(400).json({ message: "Alamat email wajib diisi!" });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const genericSuccessMessage = "Jika email terdaftar di sistem kami, tautan reset password telah dikirim ke kotak masuk Anda.";

    try {
        const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

        if (user) {
            // Buat token acak 32-byte untuk dikirim ke email pengguna
            const rawToken = crypto.randomBytes(32).toString('hex');

            // Hash token dengan SHA-256 sebelum disimpan ke database
            const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
            const resetTokenExpires = new Date(Date.now() + 15 * 60 * 1000); // Berlaku 15 menit

            await prisma.user.update({
                where: { id: user.id },
                data: {
                    resetToken: hashedToken,
                    resetTokenExpires
                }
            });

            const resetUrl = `${FRONTEND_URL}/reset-password/${rawToken}`;

            // Kirim email di latar belakang agar waktu respons & status HTTP tidak membocorkan email terdaftar
            transporter.sendMail({
                from: `"My Reading Tracker" <${process.env.EMAIL_USER}>`,
                to: user.email,
                subject: "Reset Password Akun Reading Tracker",
                html: `
                    <div style="font-family: 'Inter', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e4e4e0; border-radius: 12px; color: #2e2e32;">
                        <h2 style="margin-top: 0; color: #111113;">Permintaan Reset Password</h2>
                        <p>Halo <strong>${escapeHtml(user.username)}</strong>,</p>
                        <p>Kami menerima permintaan untuk mengatur ulang password akun Reading Tracker Anda. Klik tombol di bawah ini untuk membuat password baru:</p>
                        <div style="margin: 24px 0; text-align: center;">
                            <a href="${resetUrl}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: 600; display: inline-block;">
                                Reset Password
                            </a>
                        </div>
                        <p style="font-size: 13px; color: #6b6b73;">Tautan ini hanya berlaku selama <strong>15 menit</strong>. Jika Anda tidak merasa meminta reset password, abaikan saja email ini.</p>
                    </div>
                `
            }).catch(async (mailError) => {
                console.error("Gagal mengirim email reset password:", mailError);
                try {
                    await prisma.user.updateMany({
                        where: { id: user.id, resetToken: hashedToken },
                        data: { resetToken: null, resetTokenExpires: null }
                    });
                } catch (cleanupError) {
                    console.error("Gagal membersihkan resetToken setelah email gagal:", cleanupError);
                }
            });
        }

        return res.json({ message: genericSuccessMessage });
    } catch (error) {
        console.error("Forgot Password Error:", error);
        return res.status(500).json({ message: "Terjadi kesalahan pada server." });
    }
};

const resetPassword = async (req, res) => {
    const { token } = req.params;
    const { password } = req.body || {};

    if (typeof token !== 'string' || !token.trim()) {
        return res.status(400).json({ message: "Token reset password tidak valid." });
    }

    if (typeof password !== 'string' || password.length < 6) {
        return res.status(400).json({ message: "Password baru minimal harus terdiri dari 6 karakter!" });
    }

    try {
        // Hash token dari URL untuk dicocokkan dengan hash yang tersimpan di database
        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

        const user = await prisma.user.findFirst({
            where: {
                resetToken: hashedToken,
                resetTokenExpires: {
                    gt: new Date()
                }
            }
        });

        if (!user) {
            return res.status(400).json({ message: "Tautan reset password tidak valid atau sudah kedaluwarsa." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const resetResult = await prisma.user.updateMany({
            where: {
                id: user.id,
                resetToken: hashedToken,
                resetTokenExpires: {
                    gt: new Date()
                }
            },
            data: {
                password: hashedPassword,
                resetToken: null,
                resetTokenExpires: null,
                tokenVersion: { increment: 1 }
            }
        });

        if (resetResult.count === 0) {
            return res.status(400).json({ message: "Tautan reset password tidak valid atau sudah kedaluwarsa." });
        }

        return res.json({ message: "Password berhasil diperbarui! Silakan login dengan password baru Anda." });
    } catch (error) {
        console.error("Reset Password Error:", error);
        return res.status(500).json({ message: "Gagal mengatur ulang password." });
    }
};

const safeUserSelect = {
    id: true,
    email: true,
    username: true,
    yearlyGoal: true,
};

const updateMeSchema = z
    .object({
        username: z
            .string()
            .trim()
            .min(3, 'Username minimal 3 karakter.')
            .max(50, 'Username maksimal 50 karakter.')
            .optional(),
        yearlyGoal: z
            .number()
            .int('Target baca tahunan harus berupa bilangan bulat.')
            .min(1, 'Target baca tahunan minimal 1 buku.')
            .max(1000, 'Target baca tahunan maksimal 1000 buku.')
            .nullable()
            .optional(),
    })
    .refine((data) => data.username !== undefined || data.yearlyGoal !== undefined, {
        message: 'Minimal salah satu dari username atau yearlyGoal wajib dikirim.',
    });

const getMe = async (req, res, next) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.user.userId },
            select: safeUserSelect,
        });

        if (!user) {
            return res.status(404).json({
                message: 'Pengguna tidak ditemukan.',
                code: 'NOT_FOUND',
            });
        }

        return res.status(200).json({ user });
    } catch (error) {
        return next(error);
    }
};

const updateMe = async (req, res, next) => {
    try {
        const parsed = updateMeSchema.parse(req.body ?? {});

        const updateData = {};
        if (parsed.username !== undefined) {
            updateData.username = parsed.username;
        }
        if (parsed.yearlyGoal !== undefined) {
            updateData.yearlyGoal = parsed.yearlyGoal;
        }

        const updatedUser = await prisma.user.update({
            where: { id: req.user.userId },
            data: updateData,
            select: safeUserSelect,
        });

        return res.status(200).json({
            message: 'Profil berhasil diperbarui!',
            user: updatedUser,
        });
    } catch (error) {
        if (error?.code === 'P2002') {
            return res.status(409).json({
                message: 'Username sudah digunakan oleh pengguna lain.',
                code: 'CONFLICT',
            });
        }
        return next(error);
    }
};

module.exports = { register, login, googleLogin, forgotPassword, resetPassword, getMe, updateMe };
