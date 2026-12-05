export const PINNED_ADMIN_TOOLS_KEY = "spess_admin_pinned_tools_v1";
export const RECENT_ADMIN_TOOLS_KEY = "spess_admin_recent_tools_v1";

export const readStoredToolIds = (storage, key) => {
  try {
    const parsed = JSON.parse(storage?.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
};

export const addRecentToolId = (current = [], toolId, limit = 5) => [
  String(toolId),
  ...current.filter((id) => String(id) !== String(toolId)),
].slice(0, limit);

export const togglePinnedToolId = (current = [], toolId) => {
  const normalized = String(toolId);
  return current.includes(normalized)
    ? current.filter((id) => id !== normalized)
    : [...current, normalized];
};
