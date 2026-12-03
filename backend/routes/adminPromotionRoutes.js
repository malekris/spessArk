import express from "express";
import authAdmin, { requireAdminReauth } from "../middleware/authAdmin.js";
import {
  executePromotionsController,
  getGraduatedStudentsController,
  getPromotionHistoryController,
  previewPromotionsController,
  previewS1PromotionRollbackController,
  rollbackS1PromotionsController,
} from "../controllers/adminPromotionController.js";

const router = express.Router();

// Preview eligible learners and target class/stream.
router.get("/promotions/preview", authAdmin, previewPromotionsController);

// Execute promotions in a single transaction.
router.post("/promotions/execute", authAdmin, executePromotionsController);

// Emergency-safe reversal for an S1 -> S2 batch. Preview is mandatory in the UI;
// execution additionally requires recent admin password confirmation.
router.get("/promotions/rollback/s1/preview", authAdmin, previewS1PromotionRollbackController);
router.post(
  "/promotions/rollback/s1/execute",
  authAdmin,
  requireAdminReauth,
  rollbackS1PromotionsController
);

// Search and paginate graduated learners.
router.get("/graduated", authAdmin, getGraduatedStudentsController);

// Paginated promotion history.
router.get("/promotions/history", authAdmin, getPromotionHistoryController);

export default router;

