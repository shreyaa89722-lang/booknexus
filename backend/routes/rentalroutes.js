const express = require("express");
const {
  requestRental,
  approveRental,
  receiveRental,
  penaltyRental,
  rejectRental,
  returnRental,
  getRentals,
  getRentalById,
} = require("../controllers/rentalController");
const { protect, authorize } = require("../middleware/authMiddleware");
const { validate, rentalRequestRules } = require("../middleware/validators");

const router = express.Router();

router.route("/")
  .get(protect, getRentals)
  .post(protect, rentalRequestRules, validate, requestRental);

router.get("/:id", protect, getRentalById);
router.put("/:id/approve", protect, approveRental);
router.put("/:id/receive", protect, receiveRental);
router.post("/:id/penalty", protect, authorize("librarian", "admin"), penaltyRental);
router.put("/:id/reject", protect, rejectRental);
router.put("/:id/return", protect, returnRental);

module.exports = router;
