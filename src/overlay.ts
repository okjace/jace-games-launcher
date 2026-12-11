import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, esc, type Data } from "./api";

/**
 * The in-game overlay (Shift+Tab while a game the launcher started is running):
 * the time, what you're playing and for how long, your notes, and quick links.
 * Esc or the same key closes it.
 */
const el = document.getElementById("overlay")!;
const win = getCurrentWindow();
let data: Data | null = null;
let tick = 0;

async function draw() {
  const [p, d] = await Promise.all([api.nowPlaying().catch(() => null), api.library().catch(() => null)]);
  data = d;
  const now = new Date();
  // Settings: how dark the overlay is, and whether it shows the clock.
  document.body.style.background = `rgba(8, 10, 14, ${Math.min(95, Math.max(50, d?.settings.overlay_opacity ?? 82)) / 100})`;
  const clock = d?.settings.overlay_clock !== false;
  const mins = p ? Math.max(0, Math.floor((Date.now() / 1000 - p.started) / 60)) : 0;
  el.innerHTML = `<div class="ov-wrap">
    <div class="ov-top"><div class="brand"><span class="logo">J</span> Jace <b>Games</b> overlay</div>${clock ? `<div class="ov-clock">${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>` : `<div class="ov-clock"></div>`}<button class="btn" id="ov-close">Back to game (Esc)</button></div>
    <div class="ov-grid">
      <section class="panel"><h3>Now playing</h3>${p ? `<p class="ov-game">${esc(p.name)}</p><p class="muted">${mins < 1 ? "Just started" : `${mins} min this session`}</p>` : `<p class="muted">Nothing running from the launcher.</p>`}</section>
      <section class="panel"><h3>Notes</h3><textarea id="ov-notes" placeholder="Codes, tips, what to do next…">${esc(d?.settings.notes ?? "")}</textarea></section>
      <section class="panel"><h3>Quick links</h3><div class="col">
        <button class="btn" data-open="https://game.jace.company">Jace Games</button>
        <button class="btn" data-open="https://live.jace.company">Jace Live</button>
        <button class="btn" data-open="https://www.google.com/search?q=${encodeURIComponent((p?.name ?? "") + " guide")}">Look up a guide</button>
      </div></section>
    </div></div>`;
  document.getElementById("ov-close")?.addEventListener("click", () => void win.hide());
  document.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => b.addEventListener("click", () => void api.open(b.dataset.open!)));
  const notes = document.getElementById("ov-notes") as HTMLTextAreaElement | null;
  let t = 0;
  notes?.addEventListener("input", () => {
    clearTimeout(t);
    t = window.setTimeout(async () => {
      const fresh = await api.library();
      fresh.settings.notes = notes.value;
      await api.save(fresh);
    }, 400);
  });
}

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") void win.hide();
});
void listen("overlay-open", () => {
  void draw();
  clearInterval(tick);
  // The clock and timer, once a minute (nothing runs while the overlay is hidden).
  tick = window.setInterval(() => {
    // (Not while typing notes.)
    void win.isVisible().then((v) => (!v ? clearInterval(tick) : document.activeElement?.id !== "ov-notes" && draw()));
  }, 30_000);
});
void data;
void draw();
