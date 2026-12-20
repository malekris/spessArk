import test from "node:test";
import assert from "node:assert/strict";
import { findNearbyAccountsPlace } from "./accountsPlaces.js";

test("identifies nearby cities for captured locations", () => {
  assert.equal(findNearbyAccountsPlace(0.31628, 32.58219, 100), "Near Kampala, Uganda");
  assert.equal(findNearbyAccountsPlace(0.225, 32.31361, 100), "Near Mpigi, Uganda");
  assert.equal(findNearbyAccountsPlace(-0.60467, 30.64851, 100), "Near Mbarara, Uganda");
});

test("avoids naming a place when location is missing, imprecise or far from a city", () => {
  assert.equal(findNearbyAccountsPlace(null, null, null), null);
  assert.equal(findNearbyAccountsPlace(0.31628, 32.58219, 30000), null);
  assert.equal(findNearbyAccountsPlace(0, -140, 100), null);
});
