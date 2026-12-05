import { parseLearnerSubjects } from "./dashboardCardUtils.js";

const normalizeText = (value) => String(value || "").trim().replace(/\s+/g, " ");
const normalizeKey = (value) => normalizeText(value).toLowerCase();

const hasValidDate = (value) => {
  if (!value) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.getTime() <= Date.now();
};

const hasValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeText(value));

const learnerRecord = (learner, level) => ({
  ...learner,
  level,
  key: `${level}-${learner.id}`,
  name: normalizeText(learner.name || `${learner.first_name || ""} ${learner.last_name || ""}`),
});

export const scanAdminDataQuality = ({ oLevelLearners = [], aLevelLearners = [], teachers = [] } = {}) => {
  const issues = [];
  const affectedLearners = new Set();
  const affectedTeachers = new Set();
  const learners = [
    ...oLevelLearners.map((learner) => learnerRecord(learner, "O-Level")),
    ...aLevelLearners.map((learner) => learnerRecord(learner, "A-Level")),
  ];

  learners.forEach((learner) => {
    const missing = [];
    const gender = normalizeKey(learner.gender);
    if (!learner.name) missing.push("name");
    if (!hasValidDate(learner.dob)) missing.push("valid date of birth");
    if (!gender || !["male", "female"].includes(gender)) missing.push("gender");
    if (!normalizeText(learner.stream)) missing.push("stream");
    if (learner.level === "O-Level" && !normalizeText(learner.class_level)) missing.push("class");
    if (learner.level === "A-Level" && !normalizeText(learner.house)) missing.push("house");
    if (learner.level === "A-Level" && !normalizeText(learner.combination)) missing.push("combination");
    if (parseLearnerSubjects(learner.subjects).length === 0) missing.push("registered subjects");

    if (missing.length) {
      affectedLearners.add(learner.key);
      issues.push({
        id: `profile-${learner.key}`,
        category: "learner",
        severity: missing.includes("name") || missing.includes("class") || missing.includes("stream") ? "high" : "review",
        title: learner.name || `Unnamed ${learner.level} learner`,
        label: `${learner.level} profile incomplete`,
        detail: `Missing or invalid: ${missing.join(", ")}.`,
        target: learner.level === "A-Level" ? "aLevel" : "oLevel",
      });
    }
  });

  const duplicateGroups = new Map();
  learners.forEach((learner) => {
    const dateKey = String(learner.dob || "").slice(0, 10);
    if (!learner.name || !dateKey) return;
    const key = `${learner.level}|${normalizeKey(learner.name)}|${dateKey}`;
    if (!duplicateGroups.has(key)) duplicateGroups.set(key, []);
    duplicateGroups.get(key).push(learner);
  });

  duplicateGroups.forEach((group, key) => {
    if (group.length < 2) return;
    group.forEach((learner) => affectedLearners.add(learner.key));
    const learner = group[0];
    issues.push({
      id: `duplicate-${key}`,
      category: "duplicate",
      severity: "high",
      title: learner.name,
      label: `${group.length} possible duplicate ${learner.level} records`,
      detail: `The records share the same full name and date of birth (${String(learner.dob).slice(0, 10)}).`,
      target: learner.level === "A-Level" ? "aLevel" : "oLevel",
    });
  });

  const teacherEmailGroups = new Map();
  teachers.forEach((teacher) => {
    const missing = [];
    const teacherKey = `teacher-${teacher.id}`;
    const name = normalizeText(teacher.name);
    const email = normalizeKey(teacher.email);
    if (!name) missing.push("name");
    if (!hasValidEmail(email)) missing.push("valid email address");
    if (!normalizeText(teacher.subject1) && !normalizeText(teacher.subject2)) missing.push("teaching subject");

    if (missing.length) {
      affectedTeachers.add(teacherKey);
      issues.push({
        id: `profile-${teacherKey}`,
        category: "teacher",
        severity: !name || !hasValidEmail(email) ? "high" : "review",
        title: name || "Unnamed teacher",
        label: "Teacher account incomplete",
        detail: `Missing or invalid: ${missing.join(", ")}.`,
        target: "teachers",
      });
    }

    if (email) {
      if (!teacherEmailGroups.has(email)) teacherEmailGroups.set(email, []);
      teacherEmailGroups.get(email).push({ ...teacher, name: name || "Unnamed teacher", key: teacherKey });
    }
  });

  teacherEmailGroups.forEach((group, email) => {
    if (group.length < 2) return;
    group.forEach((teacher) => affectedTeachers.add(teacher.key));
    issues.push({
      id: `teacher-email-${email}`,
      category: "duplicate",
      severity: "high",
      title: email,
      label: `${group.length} teacher accounts share this email`,
      detail: `Accounts: ${group.map((teacher) => teacher.name).join(", ")}.`,
      target: "teachers",
    });
  });

  issues.sort((left, right) => {
    if (left.severity !== right.severity) return left.severity === "high" ? -1 : 1;
    return left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  });

  const totalRecords = learners.length + teachers.length;
  const totalAffected = affectedLearners.size + affectedTeachers.size;

  return {
    issues,
    totalRecords,
    totalAffected,
    affectedLearners: affectedLearners.size,
    affectedTeachers: affectedTeachers.size,
    duplicateGroups: issues.filter((issue) => issue.category === "duplicate").length,
    highPriority: issues.filter((issue) => issue.severity === "high").length,
    score: totalRecords ? Math.round(((totalRecords - totalAffected) / totalRecords) * 100) : 0,
  };
};
