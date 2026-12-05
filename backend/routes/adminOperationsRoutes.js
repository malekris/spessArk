import express from "express";
import authAdmin from "../middleware/authAdmin.js";
import { pool } from "../server.js";
import { readAccountsCalendarPeriod } from "../services/accountsCalendarPeriodService.js";

const router = express.Router();

const tableExists = async (tableName) => {
  const [rows] = await pool.query(
    `SELECT 1
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     LIMIT 1`,
    [tableName]
  );
  return rows.length > 0;
};

router.get("/operations/accounts-closing", authAdmin, async (_req, res) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const currentPeriod = await readAccountsCalendarPeriod(pool);
    if (!currentPeriod) {
      return res.json({
        configured: false,
        current_period: null,
        summary: null,
        message: "The school calendar is not ready for SPESS Accounts.",
      });
    }

    if (!(await tableExists("accounts_learner_payments"))) {
      return res.json({
        configured: false,
        current_period: currentPeriod,
        summary: null,
        message: "SPESS Accounts has not initialized its learner ledger yet.",
      });
    }

    const [[summary]] = await pool.query(
      `SELECT
         COUNT(*) AS total_learners,
         SUM(CASE WHEN amount_paid IS NULL THEN 1 ELSE 0 END) AS untouched_learners,
         SUM(CASE WHEN amount_paid IS NOT NULL THEN 1 ELSE 0 END) AS updated_learners,
         COALESCE(SUM(COALESCE(amount_paid, 0)), 0) AS collections,
         COALESCE(SUM(opening_balance_snapshot), 0) AS carried_in,
         COALESCE(SUM(GREATEST(
           opening_balance_snapshot + expected_amount_snapshot - COALESCE(amount_paid, 0),
           0
         )), 0) AS outstanding_balance,
         MAX(updated_at) AS last_updated_at
       FROM accounts_learner_payments
       WHERE academic_year = ? AND term = ?`,
      [currentPeriod.year, currentPeriod.term]
    );

    return res.json({
      configured: Number(summary?.total_learners || 0) > 0,
      current_period: currentPeriod,
      summary: {
        total_learners: Number(summary?.total_learners || 0),
        untouched_learners: Number(summary?.untouched_learners || 0),
        updated_learners: Number(summary?.updated_learners || 0),
        collections: Number(summary?.collections || 0),
        carried_in: Number(summary?.carried_in || 0),
        outstanding_balance: Number(summary?.outstanding_balance || 0),
        last_updated_at: summary?.last_updated_at || null,
      },
    });
  } catch (error) {
    console.error("Admin Accounts closing summary error:", error);
    return res.status(500).json({ message: "Accounts closing information could not be loaded." });
  }
});

export default router;
