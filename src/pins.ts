import { listen } from "@tauri-apps/api/event";
import { api, type Data } from "./api";
import { friends, pinCard, stats, type Friend, type Stats } from "./widgets";

/**
 * The pin panel: small cards for what you pinned in the overlay (clock, timer, notes, CPU and
 * memory, friends online), always on top in a corner while you play. Clicks pass through it.
 */
const el = document.getElementById("pins")!;
let data: Data | null = null;
let st: Stats = {};
let fr: Friend[] | null = null;
let playing: { name: string; started: number } | null = null;

async function refreshSlow() {
  data = await api.library().catch(() => data);
  playing = await api.nowPlaying().catch(() => null);
  const pins = data?.settings.overlay_pins ?? [];
  if (pins.includes("system")) st = await stats();
  if (pins.includes("friends")) fr = await friends();
}

function draw() {
  const pins = data?.settings.overlay_pins ?? [];
  const now = new Date();
  el.innerHTML = pins.map((p) => pinCard(p, { now, playing, notes: data?.settings.notes ?? "", stats: st, friends: fr })).join("");
}

let slow = 0;
async function tick() {
  if (slow++ % 15 === 0) await refreshSlow();
  else if ((data?.settings.overlay_pins ?? []).includes("system") && slow % 3 === 0) st = await stats();
  draw();
}
void listen("pins-changed", async () => {
  slow = 0;
  await tick();
});
void tick();
// Once a second while it's showing (the timer and clock); nothing heavy.
setInterval(() => document.visibilityState === "visible" && void tick(), 1000);
