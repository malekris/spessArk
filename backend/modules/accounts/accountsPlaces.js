import { readFileSync } from "node:fs";

// Adapted from GeoNames cities15000, downloaded 20 December 2026.
// https://www.geonames.org/ — CC BY 4.0: https://creativecommons.org/licenses/by/4.0/
const places = JSON.parse(readFileSync(new URL("./accountsPlaces.json", import.meta.url), "utf8"));
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
const radians = (degrees) => degrees * Math.PI / 180;

export function findNearbyAccountsPlace(latitude, longitude, accuracyMeters) {
  if (latitude == null || longitude == null) return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  const accuracy = accuracyMeters == null ? null : Number(accuracyMeters);
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
      (accuracy !== null && (!Number.isFinite(accuracy) || accuracy > 25000 || accuracy < 0))) return null;

  let nearest = null;
  let nearestDistance = 25;
  for (const [name, placeLat, placeLon, country] of places) {
    if (Math.abs(placeLat - lat) > 0.23) continue;
    const dLat = radians(placeLat - lat);
    const dLon = radians(placeLon - lon);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat)) * Math.cos(radians(placeLat)) * Math.sin(dLon / 2) ** 2;
    const distance = 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = { name, country };
    }
  }
  if (!nearest) return null;
  return `Near ${nearest.name}, ${countryNames.of(nearest.country) || nearest.country}`;
}
