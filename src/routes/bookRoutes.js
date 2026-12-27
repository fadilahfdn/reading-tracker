const express = require('express');
const router = express.Router();
const authenticateToken = require('../middleware/authMiddleware');
const bookController = require('../controllers/bookController');

// Terapkan perlindungan JWT sekali untuk seluruh endpoint /books
router.use(authenticateToken);

// Route statis (WAJIB di atas route dinamis /:id)
router.get('/search', bookController.searchExternalBook);
router.get('/stats', bookController.getBookStats);
router.get('/export', bookController.exportBooksCsv);

// Route koleksi buku milik user aktif
router.get('/', bookController.getAllBooks);
router.post('/', bookController.addBook);

// Route item buku berdasarkan ID
router.get('/:id', bookController.getBookById);
router.put('/:id/progress', bookController.updateReadingProgress);
router.put('/:id/review', bookController.addRating);
router.delete('/:id', bookController.deleteBook);

module.exports = router;