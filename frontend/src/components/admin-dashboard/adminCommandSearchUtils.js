const normalize = (value) => String(value || "").trim().toLowerCase();

export const getAdminCommandShortcut = (platform = "") =>
  /Mac|iPhone|iPad/i.test(String(platform || "")) ? "Cmd K" : "Ctrl K";

export const filterAdminCommands = (commands = [], query = "") => {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return commands;
  const words = normalizedQuery.split(/\s+/).filter(Boolean);

  return commands.filter((command) => {
    const haystack = normalize([
      command.label,
      command.description,
      command.group,
      ...(command.keywords || []),
    ].join(" "));
    return words.every((word) => haystack.includes(word));
  });
};
