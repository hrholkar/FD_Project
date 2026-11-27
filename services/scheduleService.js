const DEFAULT_TIME_ZONE = "Asia/Kolkata";

const SUPPORTED_TIME_ZONES = [
  { value: "Asia/Kolkata", label: "Asia/Kolkata (IST, UTC+05:30)" },
  { value: "UTC", label: "UTC (Coordinated Universal Time)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (GST, UTC+04:00)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (SGT, UTC+08:00)" },
  { value: "Europe/London", label: "Europe/London (GMT/BST)" },
  { value: "America/New_York", label: "America/New_York (EST/EDT)" },
];

const SUPPORTED_TZ_SET = new Set(SUPPORTED_TIME_ZONES.map((t) => t.value));

function normalizeTimeZone(tz) {
  const cleaned = typeof tz === "string" ? tz.trim() : "";
  if (SUPPORTED_TZ_SET.has(cleaned)) return cleaned;
  if (cleaned) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: cleaned }).format(new Date());
      return cleaned;
    } catch (_) {
      return DEFAULT_TIME_ZONE;
    }
  }
  return DEFAULT_TIME_ZONE;
}

function getZonedParts(date, timeZone = DEFAULT_TIME_ZONE) {
  const tz = normalizeTimeZone(timeZone);
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;

  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = {};
  for (const p of fmt.formatToParts(d)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  // Normalize midnight "24" from some locales
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    dateInput: `${parts.year}-${parts.month}-${parts.day}`,
    timeInput: `${hour}:${parts.minute}`,
    datetimeLocal: `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`,
  };
}

/**
 * Convert wall-clock date/time in `timeZone` accurately to UTC Date.
 * Uses iterative offset refinement so DST boundaries & IST (+05:30) never drift.
 */
function zonedWallClockToUtcDate({ dateStr = "", timeStr = "", combinedStr = "", timeZone = DEFAULT_TIME_ZONE } = {}) {
  const tz = normalizeTimeZone(timeZone);
  let y, m, d, hh = 0, mm = 0;

  const cleanDate = typeof dateStr === "string" ? dateStr.trim() : "";
  const cleanTime = typeof timeStr === "string" ? timeStr.trim() : "";
  const cleanCombined = typeof combinedStr === "string" ? combinedStr.trim() : "";

  if (cleanDate) {
    const dm = cleanDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!dm) throw new Error("Invalid date format. Expected YYYY-MM-DD.");
    y = Number(dm[1]);
    m = Number(dm[2]);
    d = Number(dm[3]);
    if (cleanTime) {
      const tm = cleanTime.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
      if (!tm) throw new Error("Invalid time format. Expected HH:MM.");
      hh = Number(tm[1]);
      mm = Number(tm[2]);
    }
  } else if (cleanCombined) {
    // If already includes explicit offset or Z, parse directly
    if (/(Z|[+-]\d{2}:\d{2})$/i.test(cleanCombined)) {
      const direct = new Date(cleanCombined);
      if (Number.isNaN(direct.getTime())) throw new Error("Invalid ISO date/time.");
      return direct;
    }
    const cm = cleanCombined.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!cm) throw new Error("Invalid date/time format.");
    y = Number(cm[1]);
    m = Number(cm[2]);
    d = Number(cm[3]);
    hh = Number(cm[4]);
    mm = Number(cm[5]);
  } else {
    return null;
  }

  if (m < 1 || m > 12 || d < 1 || d > 31 || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    throw new Error("Date or time value is out of valid range.");
  }

  // Initial UTC guess for wall-clock components
  const targetUtcWallMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  let candidateMs = targetUtcWallMs;

  for (let i = 0; i < 3; i++) {
    const actualParts = getZonedParts(new Date(candidateMs), tz);
    if (!actualParts) break;
    const actualWallMs = Date.UTC(
      actualParts.year,
      actualParts.month - 1,
      actualParts.day,
      actualParts.hour,
      actualParts.minute,
      0,
      0
    );
    const diff = targetUtcWallMs - actualWallMs;
    if (diff === 0) break;
    candidateMs += diff;
  }

  return new Date(candidateMs);
}

function formatDateTimeForZone(date, timeZone = DEFAULT_TIME_ZONE, { includeSeconds = false } = {}) {
  if (!date) return null;
  const tz = normalizeTimeZone(timeZone);
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;

  const parts = getZonedParts(d, tz);
  const display = new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
    hour12: true,
    timeZoneName: "short",
  }).format(d);

  const shortDisplay = new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);

  return {
    iso: d.toISOString(),
    timeZone: tz,
    dateInput: parts ? parts.dateInput : "",
    timeInput: parts ? parts.timeInput : "",
    datetimeLocal: parts ? parts.datetimeLocal : "",
    display,
    shortDisplay,
  };
}

/**
 * Determine institutional quiz lifecycle state for Admin views.
 * Draft quizzes are NEVER marked Active or Overdue.
 */
function computeAdminQuizStatus(quiz, { assignedCount = 0, uniqueSubmittedStudents = 0, nowMs = Date.now() } = {}) {
  const rawStatus = quiz?.status || "draft";
  if (rawStatus === "archived") {
    return { key: "archived", label: "Archived", tone: "muted" };
  }
  if (rawStatus !== "published") {
    return { key: "draft", label: "Draft", tone: "yellow" };
  }

  const startMs = quiz?.startDate ? new Date(quiz.startDate).getTime() : null;
  const deadlineMs = quiz?.deadline ? new Date(quiz.deadline).getTime() : null;

  if (assignedCount > 0 && uniqueSubmittedStudents >= assignedCount) {
    return { key: "completed", label: "Completed", tone: "blue" };
  }
  if (startMs && !Number.isNaN(startMs) && nowMs < startMs) {
    return { key: "scheduled", label: "Scheduled", tone: "purple" };
  }
  if (deadlineMs && !Number.isNaN(deadlineMs) && nowMs > deadlineMs) {
    return { key: "overdue", label: "Overdue", tone: "danger" };
  }
  return { key: "active", label: "Active", tone: "green" };
}

/**
 * Determine student assignment status cleanly in UTC epoch milliseconds.
 */
function computeStudentAssignmentStatus({
  quizStatus,
  startDate,
  deadline,
  maxAttempts = 1,
  submittedCount = 0,
  hasActiveAttempt = false,
  nowMs = Date.now(),
}) {
  if (quizStatus !== "published") {
    return "Unavailable";
  }
  const startMs = startDate ? new Date(startDate).getTime() : null;
  const deadlineMs = deadline ? new Date(deadline).getTime() : null;

  if (hasActiveAttempt && (!deadlineMs || nowMs <= deadlineMs)) {
    return "In Progress";
  }
  if (submittedCount >= maxAttempts) {
    return "Submitted";
  }
  if (startMs && !Number.isNaN(startMs) && nowMs < startMs) {
    return "Scheduled";
  }
  if (deadlineMs && !Number.isNaN(deadlineMs) && nowMs > deadlineMs) {
    return submittedCount > 0 ? "Submitted" : "Overdue";
  }
  return "Available";
}

module.exports = {
  DEFAULT_TIME_ZONE,
  SUPPORTED_TIME_ZONES,
  normalizeTimeZone,
  getZonedParts,
  zonedWallClockToUtcDate,
  formatDateTimeForZone,
  computeAdminQuizStatus,
  computeStudentAssignmentStatus,
};
