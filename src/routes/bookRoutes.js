const express = require('express');
const router = express.Router();
const prisma = require('../config/db');
const authenticateToken = require('../middleware/authMiddleware');
const bookController = require('../controllers/bookController');

// menerapkan perlindungan JWT ke semua endpoint
router.use(authenticateToken);

// Cari buku dari internet via Open Library API
router.get('/search', authenticateToken, bookController.searchExternalBook);

// Route statis v1
router.get('/stats', bookController.getBookStats);
router.get('/export', bookController.exportBooksCsv);

// Mengubah posisi halaman membaca terakhir
router.put('/:bookId/progress', authenticateToken, bookController.updateReadingProgress);

// Mengambil semua data buku hanya milik user yang sedang login (dengan pagination headers)
router.get('/', bookController.getAllBooks);

// Menambahkan buku baru yang otomatis terikat dengan user yang login
router.post('/', bookController.addBook);

// Mengambil detail satu buku tertentu berdasarkan ID
router.get('/:id', bookController.getBookById);

// Menghapus buku tertentu berdasarkan ID
router.delete('/:bookId', bookController.deleteBook);

// Memperbarui rating dan ulasan buku tertentu berdasarkan ID
router.put('/:id/review', authenticateToken, bookController.addRating);

module.exports = router;