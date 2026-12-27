const express = require('express');
const router = express.Router();
const authenticateToken = require('../middleware/authMiddleware');
const authController = require('../controllers/authController');

// menyambungkan alamat URL ke fungsi pekerja yang ada di controller
router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/google', authController.googleLogin);
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password/:token', authController.resetPassword);

// Route terproteksi (profil & target baca user aktif)
router.get('/me', authenticateToken, authController.getMe);
router.patch('/me', authenticateToken, authController.updateMe);

module.exports = router;
