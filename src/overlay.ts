import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, esc, type Data } from "./api";
import { achievementsFor, achievementsHtml, storeIdOf } from "./achievements";
import { chatHtml, closeChat, groupTitle, groups, openChat, openChatId, wireChat, type Group } from "./overlayChat";
import {
  PINNABLE,
  clockText,
  friendName,
  friendPic,
  friends,
  isOnline,
  saveTimer,
  stats,
  timer,
  timerValue,
  type Friend,
  type Stats,
} from "./widgets";

/**
 * The in-game overlay: see-through (the game shows behind it), with tabs you can turn on or
 * off: Home, Browser (a real browser), Friends, Notes, Timer and System. Anything can be
 * pinned to the corner so you always see it in game. Esc or the overlay key closes it.
 */
const el = document.getElementById("overlay")!;
const win = getCurrentWindow();

const TABS: [string, string][] = [
  ["home", "Home"],
  ["achievements", "Achievements"],
  ["browser", "Browser"],
  ["friends", "Friends"],
  ["groups", "Groups"],
  ["notes", "Notes"],
  ["timer", "Timer"],
  ["system", "System"],
];
const PIN_FOR: Record<string, string> = {
  home: "clock",
  notes: "notes",
  timer: "timer",
  system: "system",
  friends: "friends",
};
const QUICK: [string, string][] = [
  ["Search", "https://duckduckgo.com"],
  ["YouTube", "https://www.youtube.com"],
  ["Wiki", "https://www.wikipedia.org"],
  ["Jace Games", "https://game.jace.company"],
  ["Jace Live", "https://live.jace.company"],
];

let data: Data | null = null;
let tab = "home";
let editing = false;
let browserUrl = "";
let fr: Friend[] | null | undefined = undefined; // undefined: still loading; null: not connected
let gr: Group[] | null | undefined = undefined; // undefined: still loading; null: not connected
let st: Stats = {};
let playing: { id?: string; name: string; started: number } | null = null;
let tick = 0;
/** One browser request at a time (opening it takes a moment; a second one used to break it). */
let busy: Promise<unknown> = Promise.resolve();
const queue = <T>(f: () => Promise<T>): Promise<T> => {
  const p = busy.then(f, f);
  busy = p.catch(() => {});
  return p;
};

const enabled = () =>
  data?.settings.overlay_tabs?.length
    ? data.settings.overlay_tabs
    : TABS.map(([t]) => t);
const pins = () => data?.settings.overlay_pins ?? [];

async function save() {
  if (data) await api.save(data);
  await invoke("pins_sync").catch(() => {});
}

function panel(): string {
  switch (tab) {
    case "achievements": {
      const id = storeIdOf(playing?.id);
      if (!playing) return `<section class="panel"><h3>Achievements</h3><p class="muted">Start a game from the launcher to see its achievements.</p></section>`;
      if (!id) return `<section class="panel"><h3>Achievements</h3><p class="muted">${esc(playing.name)} has no Jace Games achievements (only games from the store can have them).</p></section>`;
      return `<section class="panel"><h3>${esc(playing.name)} <button class="btn small" id="ov-ach-refresh">Refresh</button></h3>${achievementsHtml(achievementsFor(id, draw))}</section>`;
    }
    case "home": {
      const mins = playing
        ? clockText(Date.now() - playing.started * 1000)
        : "";
      return `<section class="panel"><h3>Now playing</h3>${playing ? `<p class="ov-game">${esc(playing.name)}</p><p class="muted">${mins} this session</p><button class="btn small danger" id="ov-close-game">Close game</button>` : `<p class="muted">Nothing running from the launcher.</p>`}</section>
        <section class="panel"><h3>Quick links</h3><div class="row">${QUICK.map(([n, u]) => `<button class="btn" data-browse="${esc(u)}">${esc(n)}</button>`).join("")}</div></section>`;
    }
    case "browser":
      return `<div class="ob-bar"><button class="btn small" data-go="back" title="Back">←</button><button class="btn small" data-go="forward" title="Forward">→</button><button class="btn small" data-go="reload" title="Reload">⟳</button>
          <form id="ob-form"><input id="ob-url" value="${esc(browserUrl)}" placeholder="Search or type a web address" autocomplete="off" /></form>
          <button class="btn small" id="ob-home" title="Start page">⌂</button></div>
        <div id="ob-area" class="ob-area"><p class="muted">Loading…</p></div>`;
    case "friends": {
      if (fr === undefined) return `<section class="panel"><p class="muted">Loading your friends…</p></section>`;
      if (fr === null)
        return `<section class="panel"><p class="muted">Connect Jace Social in the launcher's Friends tab to see your friends here.</p></section>`;
      const online = fr.filter(isOnline).sort((a, b) => friendName(a).localeCompare(friendName(b)));
      const offline = fr.filter((f) => !isOnline(f)).sort((a, b) => friendName(a).localeCompare(friendName(b)));
      const person = (f: Friend, on: boolean) =>
        `<button class="person ${on ? "" : "offline"} ${openChatId() === f.uuid ? "on" : ""}" data-chat="${esc(f.uuid)}">${friendPic(f)}<span><b>${esc(friendName(f))}</b><small>${on ? (f.activity?.type === "playing" && f.activity.details ? `Playing ${esc(f.activity.details)}` : "Online") : lastSeen(f.last_seen)}</small></span></button>`;
      return `<div class="ov-two"><section class="panel ov-friends"><h3>Online (${online.length})</h3>${
        online.length ? online.map((f) => person(f, true)).join("") : `<p class="muted small">No friends online right now.</p>`
      }${offline.length ? `<h3>Offline (${offline.length})</h3>${offline.map((f) => person(f, false)).join("")}` : ""}${
        !fr.length ? `<p class="muted small">No friends yet. Add some in the launcher's Friends tab.</p>` : ""
      }</section>
        ${chatHtml()}</div>`;
    }
    case "groups": {
      if (gr === undefined) return `<section class="panel"><p class="muted">Loading your group chats…</p></section>`;
      if (gr === null)
        return `<section class="panel"><p class="muted">Connect Jace Social in the launcher's Friends tab to see your group chats here.</p></section>`;
      return `<div class="ov-two"><section class="panel ov-friends"><h3>Group chats (${gr.length})</h3>${
        gr.length
          ? gr
              .map(
                (g) =>
                  `<button class="person ${openChatId() === g.id ? "on" : ""}" data-group="${esc(g.id)}"><span class="av-wrap"><span class="av" style="width:32px;height:32px">${esc(groupTitle(g)[0]?.toUpperCase() ?? "#")}</span></span><span><b>${esc(groupTitle(g))}</b><small>${(g.members ?? []).length} people${g.unread ? ` · <b class="unread">${g.unread} new</b>` : ""}</small></span></button>`,
              )
              .join("")
          : `<p class="muted small">No group chats yet. Start one in the launcher's Groups tab.</p>`
      }</section>${chatHtml()}</div>`;
    }
    case "notes":
      return `<section class="panel"><h3>Notes</h3><textarea id="ov-notes" placeholder="Codes, tips, what to do next…">${esc(data?.settings.notes ?? "")}</textarea></section>`;
    case "timer": {
      const t = timer();
      return `<section class="panel ov-timer"><div class="row tight"><button class="btn small ${t.mode === "stopwatch" ? "primary" : ""}" data-mode="stopwatch">Stopwatch</button><button class="btn small ${t.mode === "countdown" ? "primary" : ""}" data-mode="countdown">Countdown</button></div>
        <p class="ov-big" id="ov-time">${clockText(timerValue(t))}</p>
        ${t.mode === "countdown" ? `<div class="row tight">${[1, 5, 10, 15, 30].map((m) => `<button class="btn small" data-mins="${m}">${m} min</button>`).join("")}</div>` : ""}
        <div class="row"><button class="btn primary" id="ov-start">${t.running ? "Pause" : "Start"}</button><button class="btn" id="ov-reset">Reset</button></div></section>`;
    }
    case "system":
      return `<section class="panel"><h3>System</h3><p class="ov-big small-big">CPU ${st.cpu ?? "–"}%</p><p class="ov-big small-big">RAM ${st.mem_used ?? "–"} / ${st.mem_total ?? "–"} GB</p><p class="muted small">Updates every 2 seconds while this tab is open.</p></section>`;
  }
  return "";
}

/** "Last seen 5 min ago" for an offline friend. */
function lastSeen(when?: string | null): string {
  const t = when ? Date.parse(when) : NaN;
  if (!isFinite(t)) return "Offline";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return "Last seen just now";
  if (mins < 60) return `Last seen ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Last seen ${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `Last seen ${days} day${days === 1 ? "" : "s"} ago`;
}

function settingsPanel(): string {
  const on = enabled();
  return `<section class="panel"><h3>Overlay tabs</h3><p class="muted small">Turn tabs on or off.</p>${TABS.map(([t, n]) => `<label class="check"><input type="checkbox" data-tab-on="${t}" ${on.includes(t) ? "checked" : ""} /> ${n}</label>`).join("")}</section>
    <section class="panel"><h3>Pinned in game</h3><p class="muted small">Pinned things stay in the top-right corner while you play. Clicks go right through them.</p>${PINNABLE.map(([p, n]) => `<label class="check"><input type="checkbox" data-pin-on="${p}" ${pins().includes(p) ? "checked" : ""} /> ${n}</label>`).join("")}</section>
    <section class="panel"><h3>Look</h3><label>Darkness <input type="range" min="20" max="95" step="5" id="ov-dark" value="${data?.settings.overlay_opacity ?? 55}" /></label><label class="check"><input type="checkbox" id="ov-adblock" ${data?.settings.overlay_adblock !== false ? "checked" : ""} /> Block ads in the browser <small class="muted">(turn off if a web game won't start)</small></label><label>Browser start page <input id="ov-home" value="${esc(data?.settings.overlay_home ?? "https://duckduckgo.com")}" /></label></section>`;
}

function draw() {
  const s = data?.settings;
  document.body.style.background = `rgba(8, 10, 14, ${Math.min(95, Math.max(20, s?.overlay_opacity ?? 55)) / 100})`;
  const tabs = TABS.filter(([t]) => enabled().includes(t));
  if (!tabs.some(([t]) => t === tab)) tab = tabs[0]?.[0] ?? "home";
  const pinId = PIN_FOR[tab];
  const now = new Date();
  el.innerHTML = `<div class="ov-wrap">
    <div class="ov-top"><div class="brand"><span class="logo">J</span> Jace <b>Games</b></div>
      <nav class="ov-tabs">${tabs.map(([t, n]) => `<button data-ov-tab="${t}" class="${!editing && tab === t ? "on" : ""}">${n}</button>`).join("")}<button data-ov-edit class="${editing ? "on" : ""}" title="Overlay settings">⚙</button></nav>
      ${s?.overlay_clock !== false ? `<div class="ov-clock">${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>` : `<div class="ov-clock"></div>`}
      ${!editing && pinId ? `<button class="btn small" id="ov-pin">${pins().includes(pinId) ? "📌 Unpin" : "📌 Pin"}</button>` : ""}
      <button class="btn" id="ov-close">Back to game (Esc)</button></div>
    <div class="ov-body">${editing ? settingsPanel() : panel()}</div></div>`;
  wire();
  void placeBrowser();
}

/**
 * Where the browser goes: inside #ob-area, in whole pixels, a few pixels clear of the window's
 * edges. On Linux the browser and this page share one container that grows to fit what it holds;
 * a browser reaching past the edge (even by a rounding pixel) made the container grow, this page
 * resize, the browser move again, and so on: the overlay flashed.
 */
function box(area: HTMLElement) {
  const r = area.getBoundingClientRect();
  const x = Math.floor(r.left);
  const y = Math.floor(r.top);
  const w = Math.max(50, Math.floor(Math.min(r.width, window.innerWidth - x - 8)));
  const h = Math.max(50, Math.floor(Math.min(r.height, window.innerHeight - y - 8)));
  return { x, y, w, h, key: `${x},${y},${w},${h}` };
}
let placed = ""; // the bounds last given to the browser
let shown: boolean | null = null; // whether it's showing (null = not sure: hide or show it now)

/** The browser sits where #ob-area is (and hides on other tabs). Only moves when it must. */
async function placeBrowser() {
  const area = document.getElementById("ob-area");
  if (!area || editing || tab !== "browser") {
    if (shown !== false) {
      shown = false;
      void invoke("ob_show", { show: false }).catch(() => {});
    }
    return;
  }
  const r = box(area);
  if (r.key === placed && shown === true) return;
  const url =
    browserUrl || data?.settings.overlay_home || "https://duckduckgo.com";
  await queue(async () => {
    try {
      const now = await invoke<string | null>("ob_url");
      if (now) {
        if (r.key !== placed) await invoke("ob_bounds", { x: r.x, y: r.y, w: r.w, h: r.h });
        if (shown !== true) await invoke("ob_show", { show: true });
        placed = r.key;
        shown = true;
        browserUrl = now;
        (
          document.getElementById("ob-url") as HTMLInputElement | null
        )?.setAttribute("value", now);
      } else {
        browserUrl = await invoke<string>("ob_open", { url, x: r.x, y: r.y, w: r.w, h: r.h });
        placed = r.key;
        shown = true;
      }
    } catch (e) {
      area.innerHTML = `<p class="error">${esc(String(e))}</p>`;
    }
  });
}

async function browse(url: string) {
  tab = "browser";
  editing = false;
  draw();
  const area = document.getElementById("ob-area");
  if (!area) return;
  const r = box(area);
  try {
    browserUrl = await queue(() => invoke<string>("ob_open", { url, x: r.x, y: r.y, w: r.w, h: r.h }));
    placed = r.key;
    shown = true;
    const input = document.getElementById("ob-url") as HTMLInputElement | null;
    if (input) input.value = browserUrl;
  } catch (e) {
    area.innerHTML = `<p class="error">${esc(String(e))}</p>`;
  }
}

function wire() {
  const $ = (id: string) => document.getElementById(id);
  $("ov-close")?.addEventListener("click", () => void invoke("overlay_toggle"));
  document
    .querySelectorAll<HTMLElement>("[data-ov-tab]")
    .forEach((b) =>
      b.addEventListener(
        "click",
        () => (
          // A chat belongs to its tab (friends or groups).
          b.dataset.ovTab !== tab && closeChat(),
          (tab = b.dataset.ovTab!),
          (editing = false),
          draw(),
          void refresh().then(() => {
            // Draw again with what loaded (friends, stats), if still on that tab.
            if (tab === b.dataset.ovTab && !editing) draw();
          })
        ),
      ),
    );
  document
    .querySelector("[data-ov-edit]")
    ?.addEventListener("click", () => ((editing = !editing), draw()));
  $("ov-pin")?.addEventListener("click", async () => {
    if (!data) return;
    const id = PIN_FOR[tab];
    const list = pins();
    data.settings.overlay_pins = list.includes(id)
      ? list.filter((p) => p !== id)
      : [...list, id];
    await save();
    draw();
  });
  document
    .querySelectorAll<HTMLElement>("[data-browse]")
    .forEach((b) =>
      b.addEventListener("click", () => void browse(b.dataset.browse!)),
    );
  $("ob-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = ($("ob-url") as HTMLInputElement).value.trim();
    if (v) void browse(v);
  });
  $("ob-home")?.addEventListener(
    "click",
    () => void browse(data?.settings.overlay_home || "https://duckduckgo.com"),
  );
  document.querySelectorAll<HTMLElement>("[data-go]").forEach((b) =>
    b.addEventListener("click", async () => {
      await invoke("ob_go", { action: b.dataset.go });
      setTimeout(async () => {
        const u = await invoke<string | null>("ob_url").catch(() => null);
        const input = $("ob-url") as HTMLInputElement | null;
        if (u && input) input.value = browserUrl = u;
      }, 500);
    }),
  );
  // Chats: a friend or a group (the whole conversation).
  document.querySelectorAll<HTMLElement>("[data-chat]").forEach((b) =>
    b.addEventListener("click", () => {
      const f = fr?.find((x) => x.uuid === b.dataset.chat);
      if (!f) return;
      openChat({ kind: "dm", id: f.uuid, title: friendName(f) }, [f]);
      draw();
    }),
  );
  document.querySelectorAll<HTMLElement>("[data-group]").forEach((b) =>
    b.addEventListener("click", () => {
      const g = gr?.find((x) => x.id === b.dataset.group);
      if (!g) return;
      openChat({ kind: "group", id: g.id, title: groupTitle(g) }, g.members ?? []);
      g.unread = 0;
      draw();
    }),
  );
  wireChat();
  $("ov-ach-refresh")?.addEventListener("click", () => {
    const id = storeIdOf(playing?.id);
    if (id) achievementsFor(id, draw, true);
  });
  // Close the running game (asks once more first, so it isn't closed by accident).
  const closeBtn = $("ov-close-game");
  closeBtn?.addEventListener("click", async () => {
    if (closeBtn.dataset.sure !== "1") {
      closeBtn.dataset.sure = "1";
      closeBtn.textContent = "Click again to close it";
      setTimeout(() => ((closeBtn.dataset.sure = ""), (closeBtn.textContent = "Close game")), 4000);
      return;
    }
    closeBtn.textContent = "Closing…";
    try {
      await invoke("close_game");
    } catch (e) {
      closeBtn.textContent = String(e);
    }
  });
  // Notes (saved as you type).
  const notes = $("ov-notes") as HTMLTextAreaElement | null;
  let t = 0;
  notes?.addEventListener("input", () => {
    clearTimeout(t);
    t = window.setTimeout(async () => {
      const fresh = await api.library();
      fresh.settings.notes = notes.value;
      data = fresh;
      await save();
    }, 400);
  });
  // Timer.
  document
    .querySelectorAll<HTMLElement>("[data-mode]")
    .forEach((b) =>
      b.addEventListener(
        "click",
        () => (
          saveTimer({
            ...timer(),
            mode: b.dataset.mode as "stopwatch" | "countdown",
            running: false,
            elapsed: 0,
          }),
          draw()
        ),
      ),
    );
  document
    .querySelectorAll<HTMLElement>("[data-mins]")
    .forEach((b) =>
      b.addEventListener(
        "click",
        () => (
          saveTimer({
            ...timer(),
            target: Number(b.dataset.mins) * 60_000,
            running: false,
            elapsed: 0,
          }),
          draw()
        ),
      ),
    );
  $("ov-start")?.addEventListener("click", () => {
    const tm = timer();
    saveTimer(
      tm.running
        ? {
            ...tm,
            running: false,
            elapsed: tm.elapsed + Date.now() - tm.startedAt,
          }
        : { ...tm, running: true, startedAt: Date.now() },
    );
    draw();
  });
  $("ov-reset")?.addEventListener(
    "click",
    () => (saveTimer({ ...timer(), running: false, elapsed: 0 }), draw()),
  );
  // Overlay settings.
  document.querySelectorAll<HTMLInputElement>("[data-tab-on]").forEach((c) =>
    c.addEventListener("change", async () => {
      if (!data) return;
      const on = enabled().filter((x) => x !== c.dataset.tabOn);
      data.settings.overlay_tabs = c.checked
        ? TABS.map(([x]) => x).filter(
            (x) => on.includes(x) || x === c.dataset.tabOn,
          )
        : on.length
          ? on
          : ["home"];
      await save();
      draw();
    }),
  );
  document.querySelectorAll<HTMLInputElement>("[data-pin-on]").forEach((c) =>
    c.addEventListener("change", async () => {
      if (!data) return;
      const list = pins().filter((p) => p !== c.dataset.pinOn);
      data.settings.overlay_pins = c.checked
        ? [...list, c.dataset.pinOn!]
        : list;
      await save();
    }),
  );
  $("ov-dark")?.addEventListener("change", async (e) => {
    if (!data) return;
    data.settings.overlay_opacity = Number(
      (e.target as HTMLInputElement).value,
    );
    await save();
    draw();
  });
  $("ov-adblock")?.addEventListener("change", async (e) => {
    if (!data) return;
    data.settings.overlay_adblock = (e.target as HTMLInputElement).checked;
    await save();
    // The browser picks it up when it's opened again.
    await queue(() => invoke("ob_close"));
  });
  $("ov-home")?.addEventListener("change", async (e) => {
    if (!data) return;
    data.settings.overlay_home =
      (e.target as HTMLInputElement).value.trim() || "https://duckduckgo.com";
    await save();
  });
}

async function refresh() {
  [data, playing] = await Promise.all([
    api.library().catch(() => data),
    api.nowPlaying().catch(() => null),
  ]);
  if (tab === "friends") fr = await friends();
  if (tab === "groups") gr = await groups();
  if (tab === "system") st = await stats();
}

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") void invoke("overlay_toggle");
});
// Window size changes (going fullscreen): place it again once things settle.
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => void placeBrowser(), 200);
});
// The address bar follows the page: on each page load, and every second for sites that change
// pages without loading (like YouTube). Not while you're typing in it.
const showUrl = (u: string | null) => {
  if (!u || u.startsWith("https://close.jace-games-overlay.invalid")) return;
  browserUrl = u;
  const input = document.getElementById("ob-url") as HTMLInputElement | null;
  if (input && document.activeElement !== input) input.value = u;
};
void listen<string>("ob-url", (e) => showUrl(e.payload));
setInterval(async () => {
  if (tab !== "browser" || editing || document.visibilityState !== "visible" || !document.getElementById("ob-url")) return;
  showUrl(await invoke<string | null>("ob_url").catch(() => null));
}, 1000);
// Esc pressed inside a web page in the browser.
void listen("overlay-esc", () => void invoke("overlay_toggle"));
void listen("overlay-open", async () => {
  shown = null; // showing the window can show the browser too: decide again for this tab
  await refresh();
  editing = false;
  draw();
  clearInterval(tick);
  // While it's open: the timer and clock every second, system stats every 2 (nothing runs when hidden).
  let n = 0;
  tick = window.setInterval(async () => {
    if (!(await win.isVisible())) return clearInterval(tick);
    n++;
    if (tab === "timer") {
      const t = document.getElementById("ov-time");
      if (t) t.textContent = clockText(timerValue());
    }
    if (tab === "system" && n % 2 === 0) {
      st = await stats();
      draw();
    }
    if (n % 30 === 0 && tab === "home") draw();
  }, 1000);
});
void refresh().then(draw);
