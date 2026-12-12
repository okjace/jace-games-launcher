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
