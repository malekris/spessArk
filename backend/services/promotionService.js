import { pool } from "../server.js";
import {
  getS2TransitionProfile,
  normalizeStudentSubjects,
  validateS2SubjectSelection,
} from "./promotionSubjectRules.js";

const VALID_CLASSES = ["S1", "S2", "S3", "S4"];
const STATUS_ACTIVE = "active";
const STATUS_GRADUATED = "graduated";

const PROMOTION_MAP = Object.freeze({
  S1: "S2",
  S2: "S3",
  S3: "S4",
  S4: "Graduated",
});

const toPositiveInt = (value, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

const normalizeClassLevel = (value) => String(value || "").trim().toUpperCase();
const normalizeStream = (value) => String(value || "").trim();

const buildPromotionNotes = (notes, ipAddress) => {
  const cleanNotes = String(notes || "").trim();
  const cleanIp = String(ipAddress || "").trim();
  if (cleanNotes && cleanIp) return `${cleanNotes} | IP:${cleanIp}`;
  if (cleanNotes) return cleanNotes;
  if (cleanIp) return `IP:${cleanIp}`;
  return null;
};

/**
 * Returns promotion target while preserving stream (except graduation).
 */
export function getPromotionTarget(classLevel, stream) {
  const normalizedClassLevel = normalizeClassLevel(classLevel);
  const normalizedStream = normalizeStream(stream);
  const nextClassLevel = PROMOTION_MAP[normalizedClassLevel];

  if (!nextClassLevel) return null;

  if (nextClassLevel === "Graduated") {
    return {
      fromClassLevel: normalizedClassLevel,
      fromStream: normalizedStream,
      toClassLevel: "Graduated",
      toStream: "Graduated",
      promotionType: "GRADUATED",
    };
  }

  return {
    fromClassLevel: normalizedClassLevel,
    fromStream: normalizedStream,
    toClassLevel: nextClassLevel,
    toStream: normalizedStream,
    promotionType: "PROMOTED",
  };
}

const buildEligibilitySummary = (rows = [], academicYear, target) => {
  const eligible = [];
  const skipped = {
    nonActive: 0,
    invalidClassLevel: 0,
    alreadyPromoted: 0,
    alreadyGraduated: 0,
  };

  for (const row of rows) {
    const rowClass = normalizeClassLevel(row.class_level);
    const rowStatus = String(row.status || STATUS_ACTIVE).trim().toLowerCase();
    const alreadyPromoted = Number(row.already_promoted || 0) > 0;

    if (!VALID_CLASSES.includes(rowClass)) {
      skipped.invalidClassLevel += 1;
      continue;
    }
    if (rowClass === "S4" && rowStatus === STATUS_GRADUATED) {
      skipped.alreadyGraduated += 1;
      continue;
    }
    if (rowStatus !== STATUS_ACTIVE) {
      skipped.nonActive += 1;
      continue;
    }
    if (alreadyPromoted) {
      skipped.alreadyPromoted += 1;
      continue;
    }

    const currentSubjects = normalizeStudentSubjects(row.subjects);
    const transitionProfile =
      rowClass === "S2" ? getS2TransitionProfile(currentSubjects) : null;

    eligible.push({
      id: row.id,
      name: row.name,
      gender: row.gender,
      dob: row.dob,
      fromClassLevel: row.class_level,
      fromStream: row.stream,
      toClassLevel: target.toClassLevel,
      toStream: target.toStream,
      promotionType: target.promotionType,
      status: rowStatus,
      academicYear,
      currentSubjects,
      availableOptionalSubjects: transitionProfile?.optionalSubjects || [],
      requiresSubjectSelection: rowClass === "S2",
    });
  }

  return { eligible, skipped };
};

const fetchPromotionCandidates = async (conn, { classLevel, stream, academicYear, lock = false }) => {
  const lockClause = lock ? " FOR UPDATE" : "";
  const [rows] = await conn.query(
    `
    SELECT
      s.id,
      s.name,
      s.gender,
      s.dob,
      s.class_level,
      s.stream,
      s.subjects,
      COALESCE(s.status, 'active') AS status,
      EXISTS(
        SELECT 1
        FROM student_promotions sp
        WHERE sp.student_id = s.id
          AND sp.academic_year = ?
      ) AS already_promoted
    FROM students s
    WHERE s.class_level = ?
      AND s.stream = ?
      AND COALESCE(NULLIF(s.status, ''), 'active') = 'active'
    ORDER BY s.name ASC
    ${lockClause}
    `,
    [academicYear, classLevel, stream]
  );
  return rows;
};

export async function previewPromotions({ classLevel, stream, academicYear }) {
  const normalizedClassLevel = normalizeClassLevel(classLevel);
  const normalizedStream = normalizeStream(stream);
  const normalizedAcademicYear = String(academicYear || "").trim();

  const target = getPromotionTarget(normalizedClassLevel, normalizedStream);
  if (!target) {
    return {
      ok: false,
      error: "INVALID_CLASS_LEVEL",
      message: `Invalid class_level '${classLevel}'. Expected one of: ${VALID_CLASSES.join(", ")}`,
      validClasses: VALID_CLASSES,
      classLevel: normalizedClassLevel,
      stream: normalizedStream,
      academicYear: normalizedAcademicYear,
    };
  }

  const rows = await fetchPromotionCandidates(pool, {
    classLevel: normalizedClassLevel,
    stream: normalizedStream,
    academicYear: normalizedAcademicYear,
    lock: false,
  });

  const { eligible, skipped } = buildEligibilitySummary(rows, normalizedAcademicYear, target);

  return {
    ok: true,
    classLevel: normalizedClassLevel,
    stream: normalizedStream,
    academicYear: normalizedAcademicYear,
    target,
    totalCandidates: rows.length,
    eligibleCount: eligible.length,
    skipped,
    learners: eligible,
  };
}

export async function executePromotions({
  classLevel,
  stream,
  academicYear,
  adminUserId,
  ipAddress,
  notes = "",
  subjectSelections = [],
}) {
  const normalizedClassLevel = normalizeClassLevel(classLevel);
  const normalizedStream = normalizeStream(stream);
  const normalizedAcademicYear = String(academicYear || "").trim();
  const normalizedAdminUserId = toPositiveInt(adminUserId, 1);

  const target = getPromotionTarget(normalizedClassLevel, normalizedStream);
  if (!target) {
    return {
      ok: false,
      error: "INVALID_CLASS_LEVEL",
      message: `Invalid class_level '${classLevel}'. Expected one of: ${VALID_CLASSES.join(", ")}`,
      validClasses: VALID_CLASSES,
    };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const rows = await fetchPromotionCandidates(conn, {
      classLevel: normalizedClassLevel,
      stream: normalizedStream,
      academicYear: normalizedAcademicYear,
      lock: true,
    });

    const { eligible, skipped } = buildEligibilitySummary(rows, normalizedAcademicYear, target);

    const selectionEntries = Array.isArray(subjectSelections)
      ? subjectSelections
      : Object.entries(subjectSelections || {}).map(([studentId, keptSubjects]) => ({
          studentId,
          keptSubjects,
        }));
    const selectionByLearnerId = new Map(
      selectionEntries
        .map((entry) => [Number(entry?.studentId), entry?.keptSubjects])
        .filter(([studentId]) => Number.isInteger(studentId) && studentId > 0)
    );
    const validatedS2Profiles = new Map();

    if (normalizedClassLevel === "S2") {
      const subjectSelectionErrors = eligible.reduce((errors, learner) => {
        const validation = validateS2SubjectSelection(
          learner.currentSubjects,
          selectionByLearnerId.get(Number(learner.id)) || []
        );

        if (!validation.valid) {
          errors.push({
            studentId: learner.id,
            studentName: learner.name,
            message: validation.message,
            availableOptionalSubjects: validation.optionalSubjects,
            keptSubjects: validation.keptSubjects,
          });
          return errors;
        }

        validatedS2Profiles.set(Number(learner.id), validation);
        return errors;
      }, []);

      if (subjectSelectionErrors.length > 0) {
        await conn.rollback();
        return {
          ok: false,
          error: "SUBJECT_SELECTION_REQUIRED",
          message: "Every S2 learner must retain exactly two existing optional subjects before promotion.",
          errors: subjectSelectionErrors,
        };
      }
    }

    const notesWithIp = buildPromotionNotes(notes, ipAddress);
    const historyIds = [];
    const promotedLearnerIds = [];
    let promotedCount = 0;
    let graduatedCount = 0;
    let preservedMarksCount = 0;

    for (const learner of eligible) {
      try {
        const [insertResult] = await conn.query(
          `
          INSERT INTO student_promotions
            (student_id, student_name, from_class_level, from_stream, to_class_level, to_stream, promotion_type, academic_year, promoted_by, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            learner.id,
            learner.name,
            learner.fromClassLevel,
            learner.fromStream,
            learner.toClassLevel,
            learner.toStream,
            learner.promotionType,
            normalizedAcademicYear,
            normalizedAdminUserId,
            notesWithIp,
          ]
        );

        historyIds.push(insertResult.insertId);
      } catch (err) {
        // Duplicate promotion attempt in same year: skip safely.
        if (err?.code === "ER_DUP_ENTRY") {
          skipped.alreadyPromoted += 1;
          continue;
        }
        throw err;
      }

      const nextStatus =
        learner.promotionType === "GRADUATED" ? STATUS_GRADUATED : STATUS_ACTIVE;

      const s2Profile = validatedS2Profiles.get(Number(learner.id));
      if (s2Profile) {
        await conn.query(
          `UPDATE students
           SET class_level = ?, stream = ?, status = ?, subjects = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            learner.toClassLevel,
            learner.toStream,
            nextStatus,
            JSON.stringify(s2Profile.resultingSubjects),
            learner.id,
          ]
        );
      } else {
        await conn.query(
          `
          UPDATE students
          SET
            class_level = ?,
            stream = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
          `,
          [learner.toClassLevel, learner.toStream, nextStatus, learner.id]
        );
      }

      promotedLearnerIds.push(learner.id);

      if (learner.promotionType === "GRADUATED") graduatedCount += 1;
      else promotedCount += 1;
    }

    // Historical marks remain tied to their original assignments and assessment year.
    // Promotion changes the learner's live class profile only.
    if (promotedLearnerIds.length > 0) {
      const placeholders = promotedLearnerIds.map(() => "?").join(",");
      const [[marksSummary]] = await conn.query(
        `
        SELECT COUNT(*) AS total
        FROM marks
        WHERE student_id IN (${placeholders})
        `,
        promotedLearnerIds
      );
      preservedMarksCount = Number(marksSummary?.total || 0);
    }

    await conn.commit();

    return {
      ok: true,
      classLevel: normalizedClassLevel,
      stream: normalizedStream,
      academicYear: normalizedAcademicYear,
      target,
      totalCandidates: rows.length,
      processedCount: promotedCount + graduatedCount,
      promotedCount,
      graduatedCount,
      clearedMarksCount: 0,
      preservedMarksCount,
      subjectProfilesUpdated: validatedS2Profiles.size,
      skipped,
      historyIds,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

const fetchS1PromotionRollbackRows = async (
  conn,
  { stream, academicYear, promotionIds = [], lock = false }
) => {
  const normalizedStream = normalizeStream(stream);
  const normalizedAcademicYear = String(academicYear || "").trim();
  const safePromotionIds = [...new Set(
    (Array.isArray(promotionIds) ? promotionIds : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0)
  )];
  const idClause = safePromotionIds.length > 0
    ? ` AND sp.id IN (${safePromotionIds.map(() => "?").join(",")})`
    : "";
  const lockClause = lock ? " FOR UPDATE" : "";

  const [rows] = await conn.query(
    `
    SELECT
      sp.id AS promotionId,
      sp.student_id AS studentId,
      sp.student_name AS studentName,
      sp.from_class_level AS fromClassLevel,
      sp.from_stream AS fromStream,
      sp.to_class_level AS toClassLevel,
      sp.to_stream AS toStream,
      sp.academic_year AS academicYear,
      sp.promoted_at AS promotedAt,
      s.class_level AS currentClassLevel,
      s.stream AS currentStream,
      COALESCE(NULLIF(s.status, ''), 'active') AS currentStatus
    FROM student_promotions sp
    JOIN students s ON s.id = sp.student_id
    WHERE sp.from_class_level = 'S1'
      AND sp.to_class_level = 'S2'
      AND sp.promotion_type = 'PROMOTED'
      AND sp.from_stream = ?
      AND sp.to_stream = ?
      AND sp.academic_year = ?
      ${idClause}
    ORDER BY sp.promoted_at DESC, sp.id DESC
    ${lockClause}
    `,
    [normalizedStream, normalizedStream, normalizedAcademicYear, ...safePromotionIds]
  );

  return rows;
};

const buildS1RollbackPreview = (rows = []) => {
  const learners = rows.map((row) => {
    const currentClassLevel = normalizeClassLevel(row.currentClassLevel);
    const currentStream = normalizeStream(row.currentStream);
    const currentStatus = String(row.currentStatus || STATUS_ACTIVE).trim().toLowerCase();
    const eligible =
      currentClassLevel === "S2" &&
      currentStream === normalizeStream(row.toStream) &&
      currentStatus === STATUS_ACTIVE;

    return {
      ...row,
      eligible,
      blockedReason: eligible
        ? ""
        : `Current record is ${currentClassLevel || "unknown class"} ${currentStream || "unknown stream"} (${currentStatus || "unknown status"}).`,
    };
  });

  return {
    learners,
    eligibleLearners: learners.filter((learner) => learner.eligible),
    blockedLearners: learners.filter((learner) => !learner.eligible),
  };
};

export async function previewS1PromotionRollback({ stream, academicYear }) {
  const normalizedStream = normalizeStream(stream);
  const normalizedAcademicYear = String(academicYear || "").trim();
  if (!normalizedStream || !normalizedAcademicYear) {
    return {
      ok: false,
      error: "ROLLBACK_FILTERS_REQUIRED",
      message: "Stream and academic year are required.",
    };
  }

  const rows = await fetchS1PromotionRollbackRows(pool, {
    stream: normalizedStream,
    academicYear: normalizedAcademicYear,
  });
  const preview = buildS1RollbackPreview(rows);

  return {
    ok: true,
    stream: normalizedStream,
    academicYear: normalizedAcademicYear,
    total: preview.learners.length,
    eligibleCount: preview.eligibleLearners.length,
    blockedCount: preview.blockedLearners.length,
    promotionIds: preview.eligibleLearners.map((learner) => Number(learner.promotionId)),
    learners: preview.learners,
  };
}

export async function rollbackS1Promotions({
  stream,
  academicYear,
  promotionIds,
}) {
  const normalizedStream = normalizeStream(stream);
  const normalizedAcademicYear = String(academicYear || "").trim();
  const safePromotionIds = [...new Set(
    (Array.isArray(promotionIds) ? promotionIds : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0)
  )];

  if (!normalizedStream || !normalizedAcademicYear || safePromotionIds.length === 0) {
    return {
      ok: false,
      error: "ROLLBACK_SELECTION_REQUIRED",
      message: "Preview and select the S1 promotion records before restoring them.",
    };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const rows = await fetchS1PromotionRollbackRows(conn, {
      stream: normalizedStream,
      academicYear: normalizedAcademicYear,
      promotionIds: safePromotionIds,
      lock: true,
    });

    if (rows.length !== safePromotionIds.length) {
      await conn.rollback();
      return {
        ok: false,
        error: "ROLLBACK_SELECTION_CHANGED",
        message: "The promotion records changed after preview. Refresh the rollback preview and try again.",
      };
    }

    const preview = buildS1RollbackPreview(rows);
    if (preview.blockedLearners.length > 0) {
      await conn.rollback();
      return {
        ok: false,
        error: "ROLLBACK_STATE_CHANGED",
        message: "One or more learner records changed after preview. Nothing was restored.",
        blockedLearners: preview.blockedLearners,
      };
    }

    for (const learner of preview.eligibleLearners) {
      const [updateResult] = await conn.query(
        `UPDATE students
         SET class_level = ?, stream = ?, status = 'active', updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
           AND class_level = ?
           AND stream = ?
           AND COALESCE(NULLIF(status, ''), 'active') = 'active'`,
        [
          learner.fromClassLevel,
          learner.fromStream,
          learner.studentId,
          learner.toClassLevel,
          learner.toStream,
        ]
      );
      if (updateResult.affectedRows !== 1) {
        throw new Error(`Learner ${learner.studentId} changed during rollback.`);
      }
    }

    const placeholders = safePromotionIds.map(() => "?").join(",");
    const [deleteResult] = await conn.query(
      `DELETE FROM student_promotions WHERE id IN (${placeholders})`,
      safePromotionIds
    );
    if (deleteResult.affectedRows !== safePromotionIds.length) {
      throw new Error("Not every selected promotion record could be removed.");
    }

    const learnerIds = preview.eligibleLearners.map((learner) => Number(learner.studentId));
    const learnerPlaceholders = learnerIds.map(() => "?").join(",");
    const [[marksSummary]] = await conn.query(
      `SELECT COUNT(*) AS total FROM marks WHERE student_id IN (${learnerPlaceholders})`,
      learnerIds
    );

    await conn.commit();
    return {
      ok: true,
      stream: normalizedStream,
      academicYear: normalizedAcademicYear,
      restoredCount: preview.eligibleLearners.length,
      restoredLearnerIds: learnerIds,
      preservedMarksCount: Number(marksSummary?.total || 0),
    };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

export async function getGraduatedStudents({
  search = "",
  academicYear = "",
  page = 1,
  limit = 25,
}) {
  const safePage = toPositiveInt(page, 1);
  const safeLimit = toPositiveInt(limit, 25);
  const offset = (safePage - 1) * safeLimit;

  const where = ["s.status = 'graduated'"];
  const params = [];

  const normalizedSearch = String(search || "").trim();
  if (normalizedSearch) {
    where.push("(s.name LIKE ? OR s.id = ?)");
    params.push(`%${normalizedSearch}%`, toPositiveInt(normalizedSearch, -1));
  }

  const normalizedAcademicYear = String(academicYear || "").trim();
  if (normalizedAcademicYear) {
    where.push("g.academic_year = ?");
    params.push(normalizedAcademicYear);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [countRows] = await pool.query(
    `
    SELECT COUNT(*) AS total
    FROM students s
    LEFT JOIN (
      SELECT
        sp1.student_id,
        sp1.academic_year,
        sp1.promoted_at,
        sp1.from_class_level,
        sp1.from_stream
      FROM student_promotions sp1
      JOIN (
        SELECT student_id, MAX(id) AS max_id
        FROM student_promotions
        WHERE promotion_type = 'GRADUATED'
        GROUP BY student_id
      ) latest ON latest.max_id = sp1.id
    ) g ON g.student_id = s.id
    ${whereSql}
    `,
    params
  );
  const total = Number(countRows?.[0]?.total || 0);

  const [rows] = await pool.query(
    `
    SELECT
      s.id,
      s.name,
      s.gender,
      s.dob,
      s.class_level,
      s.stream,
      s.status,
      s.created_at,
      s.updated_at,
      g.academic_year AS graduatedAcademicYear,
      g.promoted_at AS graduatedAt,
      g.from_class_level AS graduatedFromClassLevel,
      g.from_stream AS graduatedFromStream
    FROM students s
    LEFT JOIN (
      SELECT
        sp1.student_id,
        sp1.academic_year,
        sp1.promoted_at,
        sp1.from_class_level,
        sp1.from_stream
      FROM student_promotions sp1
      JOIN (
        SELECT student_id, MAX(id) AS max_id
        FROM student_promotions
        WHERE promotion_type = 'GRADUATED'
        GROUP BY student_id
      ) latest ON latest.max_id = sp1.id
    ) g ON g.student_id = s.id
    ${whereSql}
    ORDER BY g.promoted_at DESC, s.updated_at DESC, s.id DESC
    LIMIT ? OFFSET ?
    `,
    [...params, safeLimit, offset]
  );

  return {
    rows,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}

export async function getPromotionHistory({
  academicYear = "",
  page = 1,
  limit = 25,
}) {
  const safePage = toPositiveInt(page, 1);
  const safeLimit = toPositiveInt(limit, 25);
  const offset = (safePage - 1) * safeLimit;

  const where = [];
  const params = [];
  const normalizedAcademicYear = String(academicYear || "").trim();
  if (normalizedAcademicYear) {
    where.push("sp.academic_year = ?");
    params.push(normalizedAcademicYear);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM student_promotions sp ${whereSql}`,
    params
  );
  const total = Number(countRows?.[0]?.total || 0);

  const [rows] = await pool.query(
    `
    SELECT
      sp.id,
      sp.student_id AS studentId,
      sp.student_name AS studentName,
      sp.from_class_level AS fromClassLevel,
      sp.from_stream AS fromStream,
      sp.to_class_level AS toClassLevel,
      sp.to_stream AS toStream,
      sp.promotion_type AS promotionType,
      sp.academic_year AS academicYear,
      sp.promoted_by AS promotedBy,
      sp.promoted_at AS promotedAt,
      sp.notes
    FROM student_promotions sp
    ${whereSql}
    ORDER BY sp.promoted_at DESC, sp.id DESC
    LIMIT ? OFFSET ?
    `,
    [...params, safeLimit, offset]
  );

  return {
    rows,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}
