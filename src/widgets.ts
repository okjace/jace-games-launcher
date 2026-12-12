import { invoke } from "@tauri-apps/api/core";
import { esc } from "./api";

/**
 * What the overlay and the pin panel both show. The timer lives in localStorage, which the
 * two windows share (same app), so a pinned timer keeps ticking in the corner.
 */

export type Timer = { mode: "stopwatch" | "countdown"; running: boolean; startedAt: number; elapsed: number; target: number };
const KEY = "jgl-timer";

export function timer(): Timer {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? "");
    if (t && typeof t.elapsed === "number") return t;
  } catch {}
  return { mode: "stopwatch", running: false, startedAt: 0, elapsed: 0, target: 5 * 60_000 };
}
export function saveTimer(t: Timer) {
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {}
}
/** Milliseconds counted (stopwatch) or left (countdown). */
export function timerValue(t = timer()): number {
  const spent = t.elapsed + (t.running ? Date.now() - t.startedAt : 0);
  return t.mode === "countdown" ? Math.max(0, t.target - spent) : spent;
}
export function clockText(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

export type Stats = { cpu?: number; mem_used?: number; mem_total?: number };
export const stats = () => invoke<Stats>("sys_stats").catch(() => ({}) as Stats);

export type Friend = { uuid: string; name?: string; display_name?: string; online?: boolean; status?: string; activity?: { type?: string; details?: string } | null; last_seen?: string | null; avatar_url?: string | null };
export async function friends(): Promise<Friend[] | null> {
  try {
    const connected = await invoke<boolean>("social_status");
    if (!connected) return null;
    const r = await invoke<{ friends: Friend[] }>("social_call", { method: "GET", path: "/friends", body: null });
    return r.friends ?? [];
  } catch {
    return null;
  }
}
export const friendName = (f: Friend) => f.display_name || f.name || "Someone";
/** A friend's profile picture (or their first letter), with a green dot when they're online. */
export function friendPic(f: Friend, size = 32): string {
  const pic = f.avatar_url && /^https:\/\//.test(f.avatar_url)
    ? `<img class="av" style="width:${size}px;height:${size}px" src="${esc(f.avatar_url)}" alt="" loading="lazy" />`
    : `<span class="av" style="width:${size}px;height:${size}px">${esc(friendName(f)[0]?.toUpperCase() ?? "?")}</span>`;
  return `<span class="av-wrap">${pic}${isOnline(f) ? `<i class="dot"></i>` : ""}</span>`;
}
export const isOnline = (f: Friend) => !!f.online || (!!f.status && f.status !== "offline");

/** One pinned thing, small (for the pin panel). */
export function pinCard(id: string, data: { now: Date; playing: { name: string; started: number } | null; notes: string; stats: Stats; friends: Friend[] | null }): string {
  switch (id) {
    case "clock":
      return `<div class="pin"><b class="big">${data.now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</b>${data.playing ? `<small>${esc(data.playing.name)} · ${clockText(Date.now() - data.playing.started * 1000)}</small>` : ""}</div>`;
    case "timer": {
      const t = timer();
      return `<div class="pin"><small>${t.mode === "countdown" ? "Countdown" : "Stopwatch"}${t.running ? "" : " (paused)"}</small><b class="big">${clockText(timerValue(t))}</b></div>`;
    }
    case "notes":
      return data.notes.trim() ? `<div class="pin"><small>Notes</small><p>${esc(data.notes.trim().slice(0, 240))}</p></div>` : "";
    case "system":
      return `<div class="pin"><small>System</small><b>CPU ${data.stats.cpu ?? "–"}% · RAM ${data.stats.mem_used ?? "–"}/${data.stats.mem_total ?? "–"} GB</b></div>`;
    case "friends": {
      if (!data.friends) return "";
      const on = data.friends.filter(isOnline);
      return `<div class="pin"><small>Friends online: ${on.length}</small>${on
        .slice(0, 5)
        .map((f) => `<p class="pin-friend">${esc(friendName(f))}${f.activity?.type === "playing" && f.activity.details ? ` · ${esc(f.activity.details)}` : ""} ${friendPic(f, 18)}</p>`)
        .join("")}</div>`;
    }
    default:
      return "";
  }
}

export const PINNABLE: [string, string][] = [
  ["clock", "Clock and play time"],
  ["timer", "Timer"],
  ["notes", "Notes"],
  ["system", "CPU and memory"],
  ["friends", "Friends online"],
];
