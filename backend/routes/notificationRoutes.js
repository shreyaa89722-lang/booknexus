const express = require("express");
const {
  getNotifications,
  testAllNotifications,
  triggerSingleNotification,
  markAsRead,
  clearNotifications,
} = require("../controllers/notificationController");
const { protect, authorize } = require("../middleware/authMiddleware");

const router = express.Router();

router.use(protect);

router.get("/", getNotifications);
router.post("/test-all", authorize("admin"), testAllNotifications);
router.post("/trigger/:type", authorize("admin"), triggerSingleNotification);
router.put("/:id/read", markAsRead);
router.delete("/", clearNotifications);

module.exports = router;
