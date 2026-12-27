const axios = require('axios');
const { z } = require('zod');
const prisma = require('../config/db');
const { parsePositiveIntId, INT4_MAX } = require('../utils/parseId');

const ALLOWED_STATUSES = ['unread', 'reading', 'completed'];
const ALLOWED_SORT_FIELDS = ['id', 'title', 'author', 'currentPage', 'rating', 'startedAt', 'completedAt'];
const ALLOWED_SORT_ORDERS = ['asc', 'desc'];
const CSV_COLUMNS = [
    'id',
    'title',
    'author',
    'status',
    'startPage',
    'endPage',
    'currentPage',
    'rating',
    'review',
    'startedAt',
    'completedAt',
    'coverUrl',
];

const parseQueryInt = (raw, { defaultValue, min, max, label }) => {
    if (raw === undefined) return { value: defaultValue };
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
        return { error: `Parameter query '${label}' harus berupa bilangan bulat positif.` };
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        return { error: `Parameter query '${label}' harus berada di antara ${min} dan ${max}.` };
    }
    return { value: parsed };
};

const escapeCsvCell = (value) => {
    if (value === null || value === undefined) return '';
    let str = value instanceof Date ? value.toISOString() : String(value);
    // Cegah CSV formula injection saat dibuka di Excel / Google Sheets
    if (/^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
};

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

// Mengambil data buku HANYA milik user aktif (pagination headers + filter opsional)
const getAllBooks = async (req, res, next) => {
    const pageResult = parseQueryInt(req.query.page, {
        defaultValue: 1,
        min: 1,
        max: 100000,
        label: 'page',
    });
    if (pageResult.error) {
        return res.status(400).json({ message: pageResult.error, code: 'VALIDATION_ERROR' });
    }

    const limitResult = parseQueryInt(req.query.limit, {
        defaultValue: 20,
        min: 1,
        max: 100,
        label: 'limit',
    });
    if (limitResult.error) {
        return res.status(400).json({ message: limitResult.error, code: 'VALIDATION_ERROR' });
    }

    const rawStatus = req.query.status;
    let statusFilter;
    if (rawStatus !== undefined) {
        if (typeof rawStatus !== 'string' || !ALLOWED_STATUSES.includes(rawStatus)) {
            return res.status(400).json({
                message: `Parameter query 'status' harus salah satu dari: ${ALLOWED_STATUSES.join(', ')}.`,
                code: 'VALIDATION_ERROR',
            });
        }
        statusFilter = rawStatus;
    }

    const rawQ = req.query.q;
    let searchFilter;
    if (rawQ !== undefined) {
        if (typeof rawQ !== 'string' || rawQ.trim().length > 200) {
            return res.status(400).json({
                message: "Parameter query 'q' harus berupa teks maksimal 200 karakter.",
                code: 'VALIDATION_ERROR',
            });
        }
        const trimmedQ = rawQ.trim();
        if (trimmedQ.length > 0) {
            searchFilter = trimmedQ;
        }
    }

    const rawSortBy = req.query.sortBy;
    let sortBy = 'id';
    if (rawSortBy !== undefined) {
        if (typeof rawSortBy !== 'string' || !ALLOWED_SORT_FIELDS.includes(rawSortBy)) {
            return res.status(400).json({
                message: `Parameter query 'sortBy' harus salah satu dari: ${ALLOWED_SORT_FIELDS.join(', ')}.`,
                code: 'VALIDATION_ERROR',
            });
        }
        sortBy = rawSortBy;
    }

    const rawOrder = req.query.order;
    let order = 'desc';
    if (rawOrder !== undefined) {
        if (typeof rawOrder !== 'string' || !ALLOWED_SORT_ORDERS.includes(rawOrder)) {
            return res.status(400).json({
                message: "Parameter query 'order' harus 'asc' atau 'desc'.",
                code: 'VALIDATION_ERROR',
            });
        }
        order = rawOrder;
    }

    const page = pageResult.value;
    const limit = limitResult.value;
    const skip = (page - 1) * limit;

    const where = { userId: req.user.userId };
    if (statusFilter) {
        where.status = statusFilter;
    }
    if (searchFilter) {
        where.OR = [
            { title: { contains: searchFilter, mode: 'insensitive' } },
            { author: { contains: searchFilter, mode: 'insensitive' } },
        ];
    }

    // Tie-breaker id: 'desc' menjaga urutan halaman stabil bila nilai kolom sort sama
    const orderBy = sortBy === 'id' ? [{ id: order }] : [{ [sortBy]: order }, { id: 'desc' }];

    try {
        const [totalCount, books] = await Promise.all([
            prisma.book.count({ where }),
            prisma.book.findMany({ where, orderBy, skip, take: limit }),
        ]);

        const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);
        const hasNextPage = page < totalPages;
        const hasPrevPage = totalCount > 0 && page > 1;

        res.set({
            'X-Total-Count': String(totalCount),
            'X-Page': String(page),
            'X-Limit': String(limit),
            'X-Total-Pages': String(totalPages),
            'X-Has-Next-Page': String(hasNextPage),
            'X-Has-Prev-Page': String(hasPrevPage),
        });

        // Body tetap array agar kompatibel dengan Dashboard.jsx saat ini
        return res.status(200).json(books);
    } catch (error) {
        return next(error);
    }
};

// Mengambil detail satu buku milik user aktif
const getBookById = async (req, res, next) => {
    const bookIdParsed = parsePositiveIntId(req.params.id);
    if (bookIdParsed === null) {
        return res.status(400).json({
            message: 'ID Buku harus berupa bilangan bulat positif yang valid!',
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

        return res.status(200).json(book);
    } catch (error) {
        return next(error);
    }
};

// Mengambil ringkasan statistik membaca + progres target tahunan (UTC)
const getBookStats = async (req, res, next) => {
    const rawYear = req.query.year;
    let year = new Date().getUTCFullYear();

    if (rawYear !== undefined) {
        if (typeof rawYear !== 'string' || !/^\d{4}$/.test(rawYear)) {
            return res.status(400).json({
                message: "Parameter query 'year' harus berupa 4 digit angka tahun.",
                code: 'VALIDATION_ERROR',
            });
        }
        const parsedYear = Number(rawYear);
        if (parsedYear < 2000 || parsedYear > 2100) {
            return res.status(400).json({
                message: "Parameter query 'year' harus berada di antara 2000 dan 2100.",
                code: 'VALIDATION_ERROR',
            });
        }
        year = parsedYear;
    }

    const userId = req.user.userId;
    const yearStart = new Date(Date.UTC(year, 0, 1));
    const yearEnd = new Date(Date.UTC(year + 1, 0, 1));

    try {
        const [statusGroups, pageAgg, ratingAgg, completedInYearBooks, user] = await Promise.all([
            prisma.book.groupBy({
                by: ['status'],
                where: { userId },
                _count: { _all: true },
            }),
            prisma.book.aggregate({
                where: { userId },
                _sum: { currentPage: true, endPage: true },
            }),
            prisma.book.aggregate({
                where: { userId, rating: { gt: 0 } },
                _avg: { rating: true },
                _count: { rating: true },
            }),
            prisma.book.findMany({
                where: {
                    userId,
                    status: 'completed',
                    completedAt: { gte: yearStart, lt: yearEnd },
                },
                select: { completedAt: true },
            }),
            prisma.user.findUnique({
                where: { id: userId },
                select: { yearlyGoal: true },
            }),
        ]);

        const byStatus = { unread: 0, reading: 0, completed: 0 };
        let totalBooks = 0;

        for (const group of statusGroups) {
            if (group.status in byStatus) {
                byStatus[group.status] = group._count._all;
            }
            totalBooks += group._count._all;
        }

        const monthlyCounts = Array(12).fill(0);
        for (const book of completedInYearBooks) {
            if (book.completedAt) {
                monthlyCounts[book.completedAt.getUTCMonth()] += 1;
            }
        }

        const completedInYear = completedInYearBooks.length;
        const yearlyGoal = user?.yearlyGoal ?? null;

        return res.status(200).json({
            year,
            summary: {
                totalBooks,
                unreadBooks: byStatus.unread,
                readingBooks: byStatus.reading,
                completedBooks: byStatus.completed,
                totalPagesRead: pageAgg._sum.currentPage ?? 0,
                totalTargetPages: pageAgg._sum.endPage ?? 0,
                averageRating:
                    ratingAgg._avg.rating !== null
                        ? Number(ratingAgg._avg.rating.toFixed(2))
                        : null,
                ratedBooksCount: ratingAgg._count.rating,
            },
            byStatus,
            yearlyGoal: {
                target: yearlyGoal,
                completed: completedInYear,
                remaining: yearlyGoal !== null ? Math.max(0, yearlyGoal - completedInYear) : null,
                progressPercent:
                    yearlyGoal !== null
                        ? Math.min(100, Math.round((completedInYear / yearlyGoal) * 100))
                        : null,
                isReached: yearlyGoal !== null ? completedInYear >= yearlyGoal : null,
            },
            monthly: monthlyCounts.map((completed, index) => ({
                month: index + 1,
                completed,
            })),
        });
    } catch (error) {
        return next(error);
    }
};

// Export koleksi buku user aktif sebagai file CSV
const exportBooksCsv = async (req, res, next) => {
    const rawFormat = req.query.format;
    if (rawFormat !== undefined && rawFormat !== 'csv') {
        return res.status(400).json({
            message: "Saat ini parameter query 'format' hanya mendukung 'csv'.",
            code: 'VALIDATION_ERROR',
        });
    }

    const rawStatus = req.query.status;
    const where = { userId: req.user.userId };
    if (rawStatus !== undefined) {
        if (typeof rawStatus !== 'string' || !ALLOWED_STATUSES.includes(rawStatus)) {
            return res.status(400).json({
                message: `Parameter query 'status' harus salah satu dari: ${ALLOWED_STATUSES.join(', ')}.`,
                code: 'VALIDATION_ERROR',
            });
        }
        where.status = rawStatus;
    }

    try {
        const books = await prisma.book.findMany({
            where,
            orderBy: { id: 'asc' },
            select: {
                id: true,
                title: true,
                author: true,
                status: true,
                startPage: true,
                endPage: true,
                currentPage: true,
                rating: true,
                review: true,
                startedAt: true,
                completedAt: true,
                coverUrl: true,
            },
        });

        const headerLine = CSV_COLUMNS.join(',');
        const dataLines = books.map((book) =>
            CSV_COLUMNS.map((col) => escapeCsvCell(book[col])).join(',')
        );

        // membantu Excel Windows membaca karakter non-ASCII dengan benar
        const csvContent = `\uFEFF${[headerLine, ...dataLines].join('\r\n')}\r\n`;
        const dateStamp = new Date().toISOString().slice(0, 10);

        res.set({
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="reading-tracker-books-${dateStamp}.csv"`,
            'X-Content-Type-Options': 'nosniff',
        });

        return res.status(200).send(csvContent);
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
    getBookById,
    getBookStats,
    exportBooksCsv,
    addBook,
    deleteBook,
    addRating,
};