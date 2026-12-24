const GROUP_WINDOW_MS = 5 * 60 * 1000;

export function groupRecentPlays(entries) {
  const groups = [];
  for (const entry of entries) {
    const previous = groups.at(-1);
    const time = Date.parse(entry.played_at);
    if (previous && previous.username === entry.username && previous.game === entry.game &&
        Number(previous.only_you || 0) === Number(entry.only_you || 0) && Number.isFinite(time) &&
        Number.isFinite(previous.lastTime) && previous.lastTime >= time && previous.lastTime - time <= GROUP_WINDOW_MS) {
      previous.count += 1;
      previous.lastTime = time;
    } else {
      groups.push({ ...entry, count: 1, lastTime: time });
    }
  }
  return groups;
}

export function relativePlayTime(value, now = Date.now()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return { relative: 'Recently', exact: '' };
  const diff = Math.max(0, now - date.getTime());
  const exact = date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (diff < 60000) return { relative: 'Just now', exact };
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (diff < 3600000) return { relative: relative.format(-Math.floor(diff / 60000), 'minute'), exact };
  if (diff < 86400000) return { relative: relative.format(-Math.floor(diff / 3600000), 'hour'), exact };
  if (diff < 604800000) return { relative: relative.format(-Math.floor(diff / 86400000), 'day'), exact };
  return { relative: exact, exact };
}
