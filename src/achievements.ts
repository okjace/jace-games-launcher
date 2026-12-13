import { invoke } from "@tauri-apps/api/core";
import { esc } from "./api";

/** A store game's achievements (the library's Achievements tab and the overlay's). */
export type Ach = { name: string; description: string; unlocked_at: string | null; percent: number; hidden: boolean };
const cache = new Map<string, Ach[] | null>();

/** The store id ("store-<id>" in the library) when it's a Gameworks game that can have achievements. */
export const storeIdOf = (libraryId: string | undefined | null) => {
  const id = (libraryId ?? "").replace(/^store-/, "");
  return /^[0-9a-f-]{36}$/.test(id) ? id : null;
};

/** Cached list; undefined while loading (calls `then` once it arrives). */
export function achievementsFor(id: string, then: () => void, fresh = false): Ach[] | null | undefined {
  if (fresh || !cache.has(id)) {
    if (!fresh) cache.set(id, null);
    void invoke<{ achievements: Ach[] }>("games_call", { method: "GET", path: `/play/games/${id}/achievements`, body: null })
      .then((r) => (cache.set(id, r.achievements), then()))
      .catch(() => (cache.set(id, []), then()));
    return fresh ? cache.get(id) ?? undefined : undefined;
  }
  return cache.get(id) ?? undefined;
}

export function achievementsHtml(list: Ach[] | null | undefined): string {
  if (list === undefined) return `<p class="muted">Loading achievements…</p>`;
  if (!list || !list.length) return `<p class="muted">This game has no achievements yet.</p>`;
  const got = list.filter((a) => a.unlocked_at).length;
  const pct = Math.round((got / list.length) * 100);
  return `<div class="ach-head"><b>${got} of ${list.length} unlocked</b><span class="dl-bar"><i style="width:${pct}%"></i></span></div>
    <div class="ach-list">${list
      .map((a) => `<div class="ach ${a.unlocked_at ? "got" : ""}"><span>${a.unlocked_at ? "🏆" : a.hidden ? "❔" : "🔒"}</span><span><b>${esc(a.name)}</b><small>${esc(a.description)}</small>${a.unlocked_at ? `<small class="muted">Unlocked ${new Date(a.unlocked_at).toLocaleDateString()}</small>` : ""}</span><small class="muted">${a.percent}% of players</small></div>`)
      .join("")}</div>`;
}

/** Your Steam achievements for a Steam game (read from Steam's own files on this computer). */
type SteamAch = { name: string; description: string; image?: string | null; unlocked?: number | null; percent?: number | null };
type SteamAchs = { got: number; total: number; recent: SteamAch[]; todo: SteamAch[] } | null;
const steamCache = new Map<string, SteamAchs | undefined>();
export function steamAchievementsFor(appid: string, then: () => void): SteamAchs | undefined {
  if (!steamCache.has(appid)) {
    steamCache.set(appid, undefined);
    void invoke<SteamAchs>("steam_achievements", { appid })
      .then((r) => (steamCache.set(appid, r), then()))
      .catch(() => (steamCache.set(appid, null), then()));
  }
  return steamCache.get(appid);
}
/** Forget them, so they're read again (after playing). */
export const refreshSteamAchievements = () => steamCache.clear();

export function steamAchievementsHtml(a: SteamAchs | undefined): string {
  if (a === undefined) return `<p class="muted">Loading Steam achievements…</p>`;
  if (!a) return `<p class="muted">No Steam achievements to show yet. Steam saves them on this computer once you've played the game (and opened it in your Steam library).</p>`;
  if (!a.total) return `<p class="muted">This game has no Steam achievements.</p>`;
  const pct = Math.round((a.got / a.total) * 100);
  const row = (x: SteamAch, got: boolean) =>
    `<div class="ach ${got ? "got" : ""}">${x.image ? `<img class="ach-img" src="${esc(x.image)}" alt="" loading="lazy" onerror="this.remove()" />` : `<span>${got ? "🏆" : "🔒"}</span>`}<span><b>${esc(x.name)}</b><small>${esc(x.description)}</small>${got && x.unlocked ? `<small class="muted">Unlocked ${new Date(x.unlocked * 1000).toLocaleDateString()}</small>` : ""}</span>${x.percent != null ? `<small class="muted">${x.percent}% of players</small>` : ""}</div>`;
  return `<div class="ach-head"><b>${a.got} of ${a.total} Steam achievements</b><span class="dl-bar"><i style="width:${pct}%"></i></span></div>
    ${a.recent.length ? `<h3>Recently unlocked</h3><div class="ach-list">${a.recent.map((x) => row(x, true)).join("")}</div>` : ""}
    ${a.todo.length ? `<h3>Still to get${a.total - a.got > a.todo.length ? ` <small class="muted">(${a.todo.length} of ${a.total - a.got} shown)</small>` : ""}</h3><div class="ach-list">${a.todo.map((x) => row(x, false)).join("")}</div>` : ""}
    <p class="muted small">From Steam. They unlock in Steam as you play, and show up here after.</p>`;
}
