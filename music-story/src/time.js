// 日付の区切りは日本時間 (UTC+9)
const OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const jstDay = (ms = Date.now()) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10);

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// 連続投稿日数: 今日か昨日から遡って途切れずに投稿した日数
export function streak(days, today) {
  const set = new Set(days);
  let d = set.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (set.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}
