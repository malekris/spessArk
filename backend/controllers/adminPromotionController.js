import {
  executePromotions,
  getGraduatedStudents,
  getPromotionHistory,
  previewPromotions,
  previewS1PromotionRollback,
  rollbackS1Promotions,
} from "../services/promotionService.js";
import { pool } from "../server.js";
import { queueAdminYearSnapshotRefresh } from "../services/adminYearSnapshotService.js";
import { extractClientIp, logAuditEvent } from "../utils/auditLogger.js";

const resolveClassLevel = (src) =>
  String(src?.classLevel ?? src?.class_level ?? "").trim();

const resolveStream = (src) => String(src?.stream ?? "").trim();
const resolveAcademicYear = (src) =>
  String(src?.academicYear ?? src?.academic_year ?? "").trim();

export async function previewPromotionsController(req, res) {
  try {
    const classLevel = resolveClassLevel(req.query);
    const stream = resolveStream(req.query);
    const academicYear = resolveAcademicYear(req.query);

    if (!classLevel || !stream || !academicYear) {
      return res.status(400).json({
        message: "classLevel, stream and academicYear are required",
      });
    }

    const result = await previewPromotions({ classLevel, stream, academicYear });

    if (!result.ok && result.error === "INVALID_CLASS_LEVEL") {
      return res.status(400).json(result);
    }

    return res.json(result);
  } catch (err) {
    console.error("Promotion preview error:", err);
    return res.status(500).json({ message: "Failed to preview promotions" });
  }
}

export async function executePromotionsController(req, res) {
  try {
    const classLevel = resolveClassLevel(req.body);
    const stream = resolveStream(req.body);
    const academicYear = resolveAcademicYear(req.body);
    const notes = String(req.body?.notes || "").trim();
    const subjectSelections = req.body?.subjectSelections || [];

    if (!classLevel || !stream || !academicYear) {
      return res.status(400).json({
        message: "classLevel, stream and academicYear are required",
      });
    }

    const adminUserId = Number(req.admin?.id || req.body?.adminUserId || 1);
    const ipAddress = extractClientIp(req);

    const result = await executePromotions({
      classLevel,
      stream,
      academicYear,
      adminUserId,
      ipAddress,
      notes,
      subjectSelections,
    });

    if (
      !result.ok &&
      ["INVALID_CLASS_LEVEL", "SUBJECT_SELECTION_REQUIRED"].includes(result.error)
    ) {
      return res.status(400).json(result);
    }

    await logAuditEvent({
      userId: adminUserId,
      userRole: "admin",
      action: "EXECUTE_PROMOTION",
      entityType: "stream",
      entityId: null,
      description:
        `Promotion batch ${classLevel} ${stream} ${academicYear}: processed=${result.processedCount}, promoted=${result.promotedCount}, graduated=${result.graduatedCount}, marks_preserved=${result.preservedMarksCount || 0}, marks_cleared=0`,
      ipAddress,
    });

    // Keep dashboard totals and school statistics aligned with the live register.
    // Graduated S4 learners remain archived, but they are no longer active enrolment.
    queueAdminYearSnapshotRefresh(pool, "olevel-promotion");

    return res.json(result);
  } catch (err) {
    console.error("Promotion execute error:", err);
    return res.status(500).json({ message: "Failed to execute promotions" });
  }
}

export async function getGraduatedStudentsController(req, res) {
  try {
    const search = String(req.query.search || "").trim();
    const academicYear = resolveAcademicYear(req.query);
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 25);

    const result = await getGraduatedStudents({
      search,
      academicYear,
      page,
      limit,
    });

    return res.json({
      students: result.rows,
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
    });
  } catch (err) {
    console.error("Get graduated students error:", err);
    return res.status(500).json({ message: "Failed to load graduated students" });
  }
}

export async function getPromotionHistoryController(req, res) {
  try {
    const academicYear = resolveAcademicYear(req.query);
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 25);

    const result = await getPromotionHistory({
      academicYear,
      page,
      limit,
    });

    return res.json({
      rows: result.rows,
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
    });
  } catch (err) {
    console.error("Get promotion history error:", err);
    return res.status(500).json({ message: "Failed to load promotion history" });
  }
}

export async function previewS1PromotionRollbackController(req, res) {
  try {
    const stream = resolveStream(req.query);
    const academicYear = resolveAcademicYear(req.query);
    const result = await previewS1PromotionRollback({ stream, academicYear });

    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  } catch (err) {
    console.error("S1 promotion rollback preview error:", err);
    return res.status(500).json({ message: "Failed to preview the S1 promotion rollback" });
  }
}

export async function rollbackS1PromotionsController(req, res) {
  try {
    const stream = resolveStream(req.body);
    const academicYear = resolveAcademicYear(req.body);
    const promotionIds = req.body?.promotionIds;
    const adminUserId = Number(req.admin?.id || 1);
    const ipAddress = extractClientIp(req);

    const result = await rollbackS1Promotions({
      stream,
      academicYear,
      promotionIds,
    });

    if (!result.ok) {
      const status = ["ROLLBACK_SELECTION_CHANGED", "ROLLBACK_STATE_CHANGED"].includes(result.error)
        ? 409
        : 400;
      return res.status(status).json(result);
    }

    try {
      await logAuditEvent({
        userId: adminUserId,
        userRole: "admin",
        action: "ROLLBACK_S1_PROMOTION",
        entityType: "stream",
        entityId: null,
        description:
          `Reversed S1 to S2 promotion for ${stream}, ${academicYear}: restored=${result.restoredCount}, marks_preserved=${result.preservedMarksCount}`,
        ipAddress,
      });
    } catch (auditError) {
      console.warn("S1 promotion rollback audit failed:", auditError.message);
    }

    queueAdminYearSnapshotRefresh(pool, "olevel-promotion-rollback");
    return res.json({
      ...result,
      message: `${result.restoredCount} learners were safely restored to S1. Existing S2 learners and marks were not changed.`,
    });
  } catch (err) {
    console.error("S1 promotion rollback error:", err);
    return res.status(500).json({ message: "Failed to restore the S1 promotion batch" });
  }
}
