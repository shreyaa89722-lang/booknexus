const express = require("express");
const {
  initiatePayment,
  submitUtr,
  verifyPayment,
  rejectPayment,
  processRefund,
  getTransactions,
} = require("../controllers/paymentController");
const { protect, authorize } = require("../middleware/authMiddleware");

const router = express.Router();

router.use(protect);

router.get("/", getTransactions);
router.post("/initiate", initiatePayment);
router.post("/submit-utr", submitUtr);
router.post("/verify", authorize("librarian", "admin"), verifyPayment);
router.post("/reject", authorize("librarian", "admin"), rejectPayment);
router.post("/refund", authorize("librarian", "admin"), processRefund);

module.exports = router;
