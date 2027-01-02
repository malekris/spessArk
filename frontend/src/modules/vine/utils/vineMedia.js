const API_ORIGIN = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const ARCADE_PROMO_PATHS = new Set([
  "/vine-arcade-promo.svg",
  "/public/vine-arcade-promo.svg",
]);

/** Resolve Vine media while keeping bundled promotional artwork on the SPA host. */
export const resolveVineMediaUrl = (src) => {
  const value = String(src || "").trim();
  if (!value) return "";
  if (/^(?:https?:|data:|blob:|\/\/)/i.test(value)) return value;

  if (ARCADE_PROMO_PATHS.has(value)) {
    if (typeof window !== "undefined" && window.location?.origin) {
      return `${window.location.origin}/vine-arcade-promo.svg`;
    }
    return "/vine-arcade-promo.svg";
  }

  return `${API_ORIGIN}${value.startsWith("/") ? value : `/${value}`}`;
};
