const axios = require('axios');
const { z } = require('zod');
const prisma = require('../config/db');
const { parsePositiveIntId, INT4_MAX } = require('../utils/parseId');

const isSafeHttpUrl = (value) => {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
};

const optionalCoverUrlSchema = z
    .string()
    .trim()
    .max(2048, 'URL sampul terlalu panjang.')
    .refine((val) => val === '' || isSafeHttpUrl(val), {
        message: 'URL sampul harus menggunakan protokol http:// atau https://.',
    })
    .transform((val) => (val === '' ? null : val))
    .nullable()
    .optional();

const createBookSchema = z
    .object({
        title: z.string().trim().min(1, 'Judul buku wajib diisi.').max(255, 'Judul buku maksimal 255 karakter.'),
        author: z.string().trim().min(1, 'Nama penulis wajib diisi.').max(255, 'Nama penulis maksimal 255 karakter.'),
        startPage: z
            .number()
            .int('startPage harus berupa bilangan bulat.')
            .min(0, 'startPage minimal 0.')
            .max(INT4_MAX - 1, `startPage maksimal ${INT4_MAX - 1}.`)
            .optional()
            .default(0),
        endPage: z
            .number()
            .int('endPage harus berupa bilangan bulat.')
            .min(1, 'endPage minimal 1.')
            .max(INT4_MAX, `endPage maksimal ${INT4_MAX}.`),
        coverUrl: optionalCoverUrlSchema,
    })
    .refine((data) => data.endPage > data.startPage, {
        message: 'Halaman akhir (endPage) harus lebih besar dari halaman awal (startPage).',
        path: ['endPage'],
    });

const updateProgressSchema = z.object({
    currentPage: z
        .number()
        .int('currentPage harus berupa bilangan bulat.')
        .min(0, 'currentPage minimal 0.')
        .max(INT4_MAX, `currentPage maksimal ${INT4_MAX}.`),
});

const updateReviewSchema = z
    .object({
        rating: z
            .number()
            .int('Rating harus berupa bilangan bulat.')
            .min(1, 'Rating minimal 1.')
            .max(5, 'Rating maksimal 5.')
            .nullable()
            .optional(),
        review: z
            .string()
            .trim()
            .max(2000, 'Ulasan maksimal 2000 karakter.')
            .transform((val) => (val === '' ? null : val))
            .nullable()
            .optional(),
    })
    .refine((data) => data.rating !== undefined || data.review !== undefined, {
        message: 'Minimal salah satu dari rating atau review harus diisi.',
    });

// fungsi untuk mencari buku dari Open Library API by query judul
const searchExternalBook = async (req, res) => {
    const rawTitle = req.query.title;

    if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
        return res.status(400).json({
            message: "Parameter query 'title' wajib diisi!",
            code: 'VALIDATION_ERROR',
        });
    }

    const cleanTitle = rawTitle.trim();
    if (cleanTitle.length > 200) {
        return res.status(400).json({
            message: "Parameter query 'title' maksimal 200 karakter.",
            code: 'VALIDATION_ERROR',
        });
    }

    try {
        const response = await axios.get('https://openlibrary.org/search.json', {
            params: {
                q: cleanTitle,
                limit: 5,
                fields: 'key,title,author_name,number_of_pages_median,cover_i',
            },
            timeout: 5000,
        });

        const docs = Array.isArray(response.data?.docs) ? response.data.docs : [];

        const results = docs.map((doc) => {
            const authors = Array.isArray(doc.author_name)
                ? doc.author_name.map((name) => String(name).trim()).filter(Boolean)
                : [];

            return {
                externalId: doc.key ?? null,
                title: doc.title || 'Untitled',
                author: authors.length > 0 ? authors.join(', ') : 'Unknown Author',
                totalPages: doc.number_of_pages_median ?? null,
                coverUrl: doc.cover_i
                    ? `https://covers.openlibrary.org/b/id/${encodeURIComponent(String(doc.cover_i))}-M.jpg`
                    : null,
            };
        });

        return res.json({
            message: results.length ? 'Pencarian berhasil!' : 'Buku tidak ditemukan',
            results,
        });
    } catch (error) {
        console.error('searchExternalBook error:', error.message);
        return res.status(502).json({
            message: 'Gagal mengambil data dari Open Library API',
            code: 'EXTERNAL_API_ERROR',
        });
    }
};

// memperbarui progress halaman membaca
const updateReadingProgress = async (req, res, next) => {
    const bookIdParsed = parsePositiveIntId(req.params.bookId);
    if (bookIdParsed === null) {
        return res.status(400).json({
            message: 'ID Buku harus berupa bilangan bulat positif yang valid!',
            code: 'INVALID_ID',
        });
    }

    try {
        const { currentPage } = updateProgressSchema.parse(req.body ?? {});

        // ambil data buku untuk memeriksa kepemilikan & rentang halaman
        const book = await prisma.book.findUnique({
            where: { id: bookIdParsed },
        });

        if (!book || book.userId !== req.user.userId) {
            return res.status(404).json({
                message: 'Buku tidak ditemukan atau Anda tidak memiliki akses!',
                code: 'NOT_FOUND',
            });
        }

        if (book.endPage <= book.startPage) {
            return res.status(400).json({
                message: 'Rentang halaman buku ini belum valid (endPage harus lebih besar dari startPage).',
                code: 'INVALID_BOOK_PAGES',
            });
        }

        if (currentPage < book.startPage) {
            return res.status(400).json({
                message: `Halaman tidak boleh lebih kecil dari halaman awal buku (${book.startPage} hal)!`,
                code: 'VALIDATION_ERROR',
            });
        }

        if (currentPage > book.endPage) {
            return res.status(400).json({
                message: `Halaman tidak boleh melebihi total halaman buku (${book.endPage} hal)!`,
                code: 'VALIDATION_ERROR',
            });
        }

        let newStatus = 'reading';
        const updateData = { currentPage };

        if (currentPage === book.startPage) {
            newStatus = 'unread';
            updateData.startedAt = null;
            updateData.completedAt = null;
        } else if (currentPage === book.endPage) {
            newStatus = 'completed';
            if (!book.startedAt) {
                updateData.startedAt = new Date();
            }
            if (!book.completedAt) {
                updateData.completedAt = new Date();
            }
        } else {
            if (!book.startedAt) {
                updateData.startedAt = new Date();
            }
            if (book.completedAt) {
                updateData.completedAt = null;
            }
        }

        updateData.status = newStatus;

        const updatedBook = await prisma.book.update({
            where: { id: bookIdParsed, userId: req.user.userId },
            data: updateData,
        });

        return res.json({
            message:
                newStatus === 'completed'
                    ? 'Selamat! Anda telah menyelesaikan buku ini!'
                    : 'Progress membaca berhasil diperbarui.',
            book: updatedBook,
        });
    } catch (error) {
        return next(error);
    }
};

// Mengambil semua data buku HANYA milik user yang sedang aktif
const getAllBooks = async (req, res, next) => {
    try {
        const books = await prisma.book.findMany({
            where: { userId: req.user.userId },
        });
        return res.json(books);
    } catch (error) {
        return next(error);
    }
};

// Menambahkan buku baru yang otomatis terikat dengan user yang login
const addBook = async (req, res, next) => {
    try {
        const parsed = createBookSchema.parse(req.body ?? {});

        const newBook = await prisma.book.create({
            data: {
                title: parsed.title,
                author: parsed.author,
                startPage: parsed.startPage,
                endPage: parsed.endPage,
                currentPage: parsed.startPage,
                status: 'unread',
                coverUrl: parsed.coverUrl ?? null,
                userId: req.user.userId,
                startedAt: null,
            },
        });

        return res.status(201).json(newBook);
    } catch (error) {
        return next(error);
    }
};

// Menghapus buku tertentu berdasarkan ID
const deleteBook = async (req, res, next) => {
    const bookIdParsed = parsePositiveIntId(req.params.bookId);
    if (bookIdParsed === null) {
        return res.status(400).json({
            message: 'ID Buku tidak valid!',
            code: 'INVALID_ID',
        });
    }

    try {
        const book = await prisma.book.findUnique({
            where: { id: bookIdParsed },
        });

        if (!book || book.userId !== req.user.userId) {
            return res.status(404).json({
                message: 'Buku tidak ditemukan atau Anda tidak memiliki akses!',
                code: 'NOT_FOUND',
            });
        }

        await prisma.book.delete({
            where: { id: bookIdParsed, userId: req.user.userId },
        });

        return res.json({
            message: `Buku "${book.title}" berhasil dihapus dari library Anda!`,
        });
    } catch (error) {
        return next(error);
    }
};

// Endpoint khusus untuk memperbarui Rating dan Ulasan
const addRating = async (req, res, next) => {
    const bookIdParsed = parsePositiveIntId(req.params.id);
    if (bookIdParsed === null) {
        return res.status(400).json({
            message: 'ID Buku harus berupa bilangan bulat positif yang valid!',
            code: 'INVALID_ID',
        });
    }

    try {
        const parsed = updateReviewSchema.parse(req.body ?? {});

        const book = await prisma.book.findUnique({
            where: { id: bookIdParsed },
        });

        if (!book || book.userId !== req.user.userId) {
            return res.status(404).json({
                message: 'Buku tidak ditemukan atau Anda tidak memiliki akses!',
                code: 'NOT_FOUND',
            });
        }

        const updateData = {};
        if (parsed.rating !== undefined) {
            updateData.rating = parsed.rating;
        }
        if (parsed.review !== undefined) {
            updateData.review = parsed.review;
        }

        const updatedBook = await prisma.book.update({
            where: { id: bookIdParsed, userId: req.user.userId },
            data: updateData,
        });

        return res.status(200).json({
            message: 'Ulasan berhasil disimpan!',
            book: updatedBook,
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    searchExternalBook,
    updateReadingProgress,
    getAllBooks,
    addBook,
    deleteBook,
    addRating,
};