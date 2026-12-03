-- Stores the exact learner fields changed by promotion so any class transition
-- can be reversed without guessing, including S2 optional-subject profiles.

ALTER TABLE student_promotions
  ADD COLUMN previous_state_json LONGTEXT NULL AFTER notes;
