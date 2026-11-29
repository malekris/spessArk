import test from "node:test";
import assert from "node:assert/strict";
import { buildPublicSystemStatus } from "./publicSystemStatusService.js";

test("reports all configured services as operational", () => {
  const result = buildPublicSystemStatus({
    databaseOk: true,
    maintenanceCheckOk: true,
    boardingConfigured: true,
    accountsConfigured: true,
  });

  assert.equal(result.overall, "operational");
  assert.ok(result.services.every((service) => service.status === "operational"));
});

test("distinguishes ARK maintenance from an outage", () => {
  const result = buildPublicSystemStatus({
    databaseOk: true,
    maintenanceCheckOk: true,
    maintenance: { enabled: true, eta: "Monday morning" },
    boardingConfigured: true,
    accountsConfigured: true,
  });

  assert.equal(result.overall, "maintenance");
  assert.equal(result.services.find((service) => service.id === "ark")?.status, "maintenance");
  assert.equal(result.services.find((service) => service.id === "vine")?.status, "operational");
});

test("shows setup gaps as degraded without exposing configuration names", () => {
  const result = buildPublicSystemStatus({
    databaseOk: true,
    maintenanceCheckOk: true,
    boardingConfigured: false,
    accountsConfigured: true,
  });
  const boarding = result.services.find((service) => service.id === "boarding");

  assert.equal(result.overall, "degraded");
  assert.equal(boarding?.status, "degraded");
  assert.equal(boarding?.detail, "Portal setup needs attention");
  assert.equal(JSON.stringify(result).includes("BOARDING_ADMIN"), false);
});

test("marks shared services unavailable when the database check fails", () => {
  const result = buildPublicSystemStatus({ databaseOk: false });

  assert.equal(result.overall, "outage");
  assert.equal(
    result.infrastructure.find((service) => service.id === "database")?.status,
    "outage"
  );
  assert.ok(result.services.every((service) => service.status === "outage"));
});
