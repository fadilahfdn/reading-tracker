const jwt = require('jsonwebtoken');
const prisma = require('../config/db');
const { INT4_MAX } = require('../utils/parseId');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
    throw new Error("FATAL: JWT_SECRET belum dikonfigurasi di environment variables!");
}

const authenticateToken = async (req, res, next) => {
    // mengambil token dari header HTTP 'Authorization'
    const authHeader = req.header('authorization');
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({message: "Akses ditolak! Token tidak ditemukan."});
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
        return res.status(401).json({ message: "Akses ditolak! Token tidak ditemukan." });
    }

    let verified;
    try {
        // verifikasi keaslian token
        verified = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (error) {
        console.log("Error Verifikasi JWT:", error.message);
        return res.status(403).json({message: "Token tidak valid atau telah kedaluwarsa!"});
    }

    // Validasi struktur payload wajib + batas INT4 PostgreSQL
    if (
        typeof verified !== 'object' ||
        verified === null ||
        !Number.isInteger(verified.userId) ||
        verified.userId <= 0 ||
        verified.userId > INT4_MAX ||
        !Number.isInteger(verified.tokenVersion) ||
        verified.tokenVersion < 0
    ) {
        return res.status(401).json({ message: "Token tidak valid. Silakan login kembali." });
    }

    try {
        const user = await prisma.user.findUnique({
            where: { id: verified.userId },
            select: { id: true, username: true, tokenVersion: true }
        });

        if (!user || user.tokenVersion !== verified.tokenVersion) {
            return res.status(401).json({ message: "Sesi tidak lagi berlaku. Silakan login kembali." });
        }

        req.user = {
            userId: user.id,
            username: user.username,
            tokenVersion: user.tokenVersion
        };

        return next();
    } catch (dbError) {
        console.error("Auth Middleware DB Error:", dbError);
        return res.status(500).json({ message: "Terjadi kesalahan pada server saat memverifikasi sesi." });
    }
};

module.exports = authenticateToken;
