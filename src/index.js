const express = require('express');
const cors = require('cors');
const { z } = require('zod');
const prisma = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const bookRoutes = require('./routes/bookRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
    exposedHeaders: [
        'X-Total-Count',
        'X-Page',
        'X-Limit',
        'X-Total-Pages',
        'X-Has-Next-Page',
        'X-Has-Prev-Page',
        'Content-Disposition',
    ],
}));
app.use(express.json());

app.get('/', (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'Reading Tracker API',
        health: '/health',
    });
});

app.get('/health', async (req, res) => {
   let timeoutId;
    try {
        const pingPromise = prisma.$queryRaw`SELECT 1`;
        pingPromise.catch(() => {}); // cegah unhandledRejection jika timeout selesai lebih dulu

        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('DB ping timeout')), 3000);
        });

        await Promise.race([pingPromise, timeoutPromise]);

        return res.status(200).json({
            status: 'ok',
            database: 'up',
            timestamp: new Date().toISOString(),
        });
    } catch (err) {
        console.error('[health]: Database ping gagal:', err.message);
        return res.status(503).json({
            status: 'degraded',
            database: 'down',
            timestamp: new Date().toISOString(),
        });
    } finally {
        clearTimeout(timeoutId);
    }
});

// Menyambungkan seluruh rute autentikasi ke server utama
app.use('/auth', authRoutes);
app.use('/books', bookRoutes);

// Global error handler
app.use((err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }

    // Body JSON tidak valid dari express.json()
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({
            message: 'Format JSON pada request body tidak valid.',
            code: 'INVALID_JSON',
        });
    }

    // Validasi Zod v4 (menggunakan err.issues, bukan err.errors)
    if (err instanceof z.ZodError || (err?.name === 'ZodError' && Array.isArray(err.issues))) {
        return res.status(400).json({
            message: err.issues[0]?.message || 'Data yang dikirim tidak valid.',
            code: 'VALIDATION_ERROR',
            details: err.issues.map((issue) => ({
                path: issue.path.map(String).join('.'),
                message: issue.message,
            })),
        });
    }

    // Error Prisma yang umum
    if (err?.code === 'P2002') {
        return res.status(409).json({
            message: 'Data sudah terdaftar atau melanggar aturan unik.',
            code: 'CONFLICT',
        });
    }
    if (err?.code === 'P2025') {
        return res.status(404).json({
            message: 'Data yang diminta tidak ditemukan.',
            code: 'NOT_FOUND',
        });
    }

    // Error kustom dengan statusCode eksplisit
    if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600) {
        const body = {
            message: err.message || 'Permintaan tidak dapat diproses.',
            code: err.code || 'APP_ERROR',
        };
        if (err.details !== undefined) {
            body.details = err.details;
        }
        return res.status(err.statusCode).json(body);
    }

    console.error('[error]:', err);
    return res.status(500).json({
        message: 'Terjadi kesalahan internal pada server.',
        code: 'INTERNAL_ERROR',
    });
});

app.listen(PORT, () => {
    console.log(`[server]: Server berjalan rapi di http://localhost:${PORT}`);
});
