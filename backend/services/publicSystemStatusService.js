const STATUS = Object.freeze({
  OPERATIONAL: "operational",
  DEGRADED: "degraded",
  MAINTENANCE: "maintenance",
  OUTAGE: "outage",
});

const statusItem = (id, name, status, detail) => ({ id, name, status, detail });

export const buildPublicSystemStatus = ({
  checkedAt = new Date().toISOString(),
  responseTimeMs = 0,
  databaseOk = false,
  maintenanceCheckOk = false,
  maintenance = {},
  boardingConfigured = false,
  accountsConfigured = false,
} = {}) => {
  const sharedServiceStatus = databaseOk ? STATUS.OPERATIONAL : STATUS.OUTAGE;
  const sharedServiceDetail = databaseOk
    ? "Available"
    : "Temporarily unavailable";

  let arkStatus = sharedServiceStatus;
  let arkDetail = sharedServiceDetail;

  if (databaseOk && !maintenanceCheckOk) {
    arkStatus = STATUS.DEGRADED;
    arkDetail = "Status verification is temporarily limited";
  } else if (databaseOk && maintenance?.enabled) {
    arkStatus = STATUS.MAINTENANCE;
    arkDetail = maintenance?.eta
      ? `Scheduled maintenance. Expected return: ${maintenance.eta}`
      : "Scheduled maintenance is active";
  }

  const services = [
    statusItem("ark", "SPESS ARK", arkStatus, arkDetail),
    statusItem("vine", "SPESS VINE", sharedServiceStatus, sharedServiceDetail),
    statusItem(
      "boarding",
      "Boarding Portal",
      !databaseOk
        ? STATUS.OUTAGE
        : boardingConfigured
          ? STATUS.OPERATIONAL
          : STATUS.DEGRADED,
      !databaseOk
        ? sharedServiceDetail
        : boardingConfigured
          ? "Available"
          : "Portal setup needs attention"
    ),
    statusItem(
      "accounts",
      "SPESS Accounts",
      !databaseOk
        ? STATUS.OUTAGE
        : accountsConfigured
          ? STATUS.OPERATIONAL
          : STATUS.DEGRADED,
      !databaseOk
        ? sharedServiceDetail
        : accountsConfigured
          ? "Available"
          : "Portal setup needs attention"
    ),
  ];

  const infrastructure = [
    statusItem("api", "Application API", STATUS.OPERATIONAL, "Responding"),
    statusItem(
      "database",
      "Database",
      databaseOk ? STATUS.OPERATIONAL : STATUS.OUTAGE,
      databaseOk ? "Connected" : "Connection unavailable"
    ),
  ];

  const allStatuses = [...services, ...infrastructure].map((item) => item.status);
  const overall = allStatuses.includes(STATUS.OUTAGE)
    ? STATUS.OUTAGE
    : allStatuses.includes(STATUS.DEGRADED)
      ? STATUS.DEGRADED
      : allStatuses.includes(STATUS.MAINTENANCE)
        ? STATUS.MAINTENANCE
        : STATUS.OPERATIONAL;

  return {
    overall,
    checkedAt,
    responseTimeMs: Math.max(0, Number(responseTimeMs) || 0),
    services,
    infrastructure,
  };
};

export { STATUS as PUBLIC_SYSTEM_STATUS };
