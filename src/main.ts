import { listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { achievementsFor, achievementsHtml, storeIdOf, steamAchievementsFor, steamAchievementsHtml, refreshSteamAchievements } from "./achievements";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { closeChat, friendsView, groupsView, primeSocial, sendPresence, setChatSounds, socialConnected, wireSocial } from "./social";
import { applyLook, keyRecording, settingsHtml, wireSettings } from "./settings";
import { gamesProfileView, wireGamesProfile } from "./profile";
import { gamePage, wireGamePage, type CatalogGame, type PageCtx, type StoreVersion } from "./store";
import { invoke } from "@tauri-apps/api/core";
import { api, esc, hours, newGame, steamArt, type Data, type Found, type Game, type JaceUser, type SetupState, type OneClientStatus } from "./api";

const GAMES_SITE = "https://game.jace.company";
const REPO = "okjace/jace-games-launcher";

const root = document.getElementById("app")!;
let data: Data = { games: [], settings: { overlay_key: "Shift+Tab", overlay_on: true, hide_while_playing: true, auto_steam: true, notes: "" } };
type Tab = "library" | "store" | "friends" | "groups" | "add" | "settings" | "profile";
let tab: Tab = "library";
let selected: string | null = null;
let query = "";
let toastTimer = 0;
let me: JaceUser | null = null;
let appVersion = "";

// ---------- helpers ----------

function toast(text: string, bad = false) {
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.className = bad ? "toast bad show" : "toast show";
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t!.classList.remove("show"), 3200);
}

async function save() {
  try {
    await api.save(data);
  } catch (e) {
    toast(`Couldn't save: ${e}`, true);
  }
}

/** The content filter: "off", "mature" (hides adult games) or "strict" (also violent ones). Unknown ratings show. */
function allowed(rating?: string | null): boolean {
  const f = data.settings.filter ?? "mature";
  if (f === "off" || !rating || rating === "unknown") return true;
  if (f === "strict") return rating === "everyone" || rating === "teen";
  return rating !== "mature";
}
const visibleGames = () => data.games.filter((g) => allowed(g.rating));

const art = (g: Game) => g.image ?? (g.kind === "steam" ? steamArt(g.target) : null);
const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
const badge = (g: Game) => ({ steam: "Steam", web: "Browser", link: "Link", app: g.source === "detected" ? "Found" : "App" })[g.kind];

function tile(g: Game, big = false) {
  const a = art(g);
  return `<div class="art ${big ? "big" : ""}">${a ? `<img src="${esc(a)}" alt="" loading="lazy" onerror="this.remove()" />` : ""}<span>${esc(initials(g.name))}</span></div>`;
}

// ---------- adding games ----------

/** Steam games you have that aren't installed here (loaded once; again after Steam changes). */
let steamMissing: { appid: string; name: string; image: string }[] | null | undefined;
let steamMissingError = "";
function loadSteamMissing(force = false) {
  if (steamMissing !== undefined && !force) return;
  steamMissing = null;
  invoke<{ appid: string; name: string; image: string }[]>("steam_not_installed")
    .then((l) => ((steamMissing = l), (steamMissingError = "")))
    .catch((e) => ((steamMissing = []), (steamMissingError = String(e))))
    .finally(() => tab === "library" && !selected && render());
}
/** Is Steam installed (checked once; again after installing it)? */
let steamState: { installed: boolean; can_install: boolean } | null = null;
let gettingSteam = false;
function loadSteamState() {
  if (steamState) return;
  steamState = { installed: true, can_install: false }; // until we know
  invoke<{ installed: boolean; can_install: boolean }>("steam_status").then((s) => ((steamState = s), render())).catch(() => {});
}
function getSteamButton(): string {
  if (gettingSteam) return `<button class="btn small" disabled>Installing Steam… (a few minutes)</button>`;
  return `<button class="btn small primary" data-getsteam>${steamState?.can_install ? "Install Steam" : "Get Steam"}</button>`;
}

/** Steam games taken off the "Not installed" list (kept on this computer). */
const steamHidden = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem("steam-hidden") ?? "[]");
  } catch {
    return [];
  }
};
function steamMissingHtml(): string {
  loadSteamState();
  if (steamState && !steamState.installed) return `<h2>Steam</h2><div class="panel"><p>Steam isn't on this computer. Install it to play your Steam games from here.</p><div class="row tight">${getSteamButton()}</div></div>`;
  if (!data.games.some((g) => g.kind === "steam") && !data.settings.steam_key) return "";
  loadSteamMissing();
  if (steamMissing === null) return `<h2>Not installed <span class="muted small">from Steam</span></h2><p class="muted small">Looking at your Steam library…</p>`;
  if (steamMissingError) return `<h2>Not installed <span class="muted small">from Steam</span></h2><p class="muted small">${esc(steamMissingError)}</p>`;
  const hiddenIds = steamHidden();
  const list = (steamMissing ?? []).filter((s) => !hiddenIds.includes(s.appid));
  if (!list.length) return hiddenIds.length ? `<p class="muted small">${hiddenIds.length} hidden Steam game${hiddenIds.length === 1 ? "" : "s"} · <button class="link" data-steamunhide>Show them again</button></p>` : "";
  return `<h2>Not installed <span class="muted small">from Steam · ${list.length}</span></h2>
    <div class="grid">${list.map((s) => `<div class="card not-installed"><div class="art"><img src="${esc(s.image)}" alt="" loading="lazy" onerror="this.remove()" /><span>${esc(initials(s.name))}</span></div><b>${esc(s.name)}</b><div class="row tight"><button class="btn small primary" data-steaminstall="${esc(s.appid)}">Install</button><button class="btn small" data-steamhide="${esc(s.appid)}" title="Take it off this list (for games you removed from Steam)">Hide</button></div></div>`).join("")}</div>
    <p class="muted small">${data.settings.steam_key ? "" : "These are Steam games you've played. Steam doesn't say which ones you've removed or refunded, so use Hide for those, or add a Steam Web API key in Settings for an exact list. "}${hiddenIds.length ? `${hiddenIds.length} hidden · <button class="link" data-steamunhide>Show them again</button>` : ""}</p>`;
}

/** After Install: look for newly installed Steam games every 30 seconds for an hour (quietly). */
let installWatch = 0;
function watchSteamInstall() {
  clearInterval(installWatch);
  let left = 120;
  installWatch = window.setInterval(async () => {
    const before = data.games.length;
    await importSteam(true);
    if (data.games.length > before) {
      loadSteamMissing(true);
      toast("A Steam game finished installing. It's in your library now.");
    }
    if (--left <= 0) clearInterval(installWatch);
  }, 30_000);
}

async function importSteam(quiet = false) {
  const found = await api.steam().catch(() => []);
  const fresh = found.map((s) => newGame({ id: `steam-${s.appid}`, name: s.name, kind: "steam", target: s.appid, source: "steam", cwd: s.folder }));
  const before = data.games.length;
  data = await api.add(fresh);
  // Content ratings from Steam for the content filter (in the background).
  void api.rateGames().then((d) => ((data = d), render())).catch(() => {});
  const added = data.games.length - before;
  if (!quiet) toast(found.length === 0 ? "No Steam games found on this computer." : added ? `Added ${added} Steam game${added === 1 ? "" : "s"}.` : "Your Steam games are already here.");
  if (added) steamMissing = undefined; // installed ones leave the "Not installed" list
  if (!quiet || added) render();
}

async function addFound(f: Found) {
  data = await api.add([newGame({ id: `found-${f.name.toLowerCase().replace(/\W+/g, "-")}`, name: f.name, kind: f.kind, target: f.target, args: f.args, source: "detected" })]);
  toast(`Added ${f.name}.`);
  render();
}

async function addProgram() {
  const picked = await pickFile({
    multiple: false,
    directory: false,
    title: "Pick a game or app",
    filters: navigator.userAgent.includes("Windows") ? [{ name: "Programs", extensions: ["exe", "lnk", "bat", "cmd", "url"] }] : [],
  }).catch(() => null);
  if (!picked || Array.isArray(picked)) return;
  const path = String(picked);
  const file = path.split(/[\\/]/).pop() ?? path;
  const name = file.replace(/\.(exe|app|AppImage|desktop|lnk|bat|cmd|sh|x86_64)$/i, "").replace(/[-_]+/g, " ").trim() || file;
  data = await api.add([newGame({ name, kind: /\.(lnk|url)$/i.test(path) ? "link" : "app", target: path })]);
  selected = data.games[data.games.length - 1]?.id ?? null;
  tab = "library";
  toast(`Added ${name}. You can rename it in its settings.`);
  render();
}

// ---------- playing ----------

async function play(g: Game) {
  if (data.settings.confirm_play && !confirm(`Start ${g.name}?`)) return;
  if (g.kind === "web") {
    // Browser games open in their own light launcher window.
    const label = `game-${g.id.replace(/[^a-zA-Z0-9-]/g, "")}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) return void existing.setFocus();
    new WebviewWindow(label, { url: g.target, title: g.name, width: 1100, height: 760, center: true });
    g.last_played = Math.floor(Date.now() / 1000);
    await save();
    return;
  }
  try {
    await api.play(g.id);
    toast(g.kind === "steam" ? `Starting ${g.name} through Steam…` : `Starting ${g.name}…`);
  } catch (e) {
    toast(String(e), true);
  }
}

// ---------- views ----------

/** The library's order, from Settings: name, recently played, or most played. */
function bySetting(a: Game, b: Game): number {
  const s = data.settings.sort;
  if (s === "recent") return (b.last_played ?? 0) - (a.last_played ?? 0) || a.name.localeCompare(b.name);
  if (s === "playtime") return b.playtime - a.playtime || a.name.localeCompare(b.name);
  return a.name.localeCompare(b.name);
}

function sidebar(): string {
  const shown = visibleGames()
    .filter((g) => !query || g.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || bySetting(a, b));
  return `<aside class="side">
    <input id="search" class="search" placeholder="Search your games" value="${esc(query)}" aria-label="Search your games" />
    <ul class="list">${
      shown.length
        ? shown.map((g) => `<li><button data-pick="${esc(g.id)}" class="${g.id === selected ? "on" : ""}">${g.favorite ? "★ " : ""}${esc(g.name)}</button></li>`).join("")
        : `<li class="muted small pad">${data.games.length ? "No matches." : "No games yet. Add some!"}</li>`
    }</ul>
  </aside>`;
}

/** Windows games on Linux: which Proton runs it. */
function protonPicker(g: Game): string {
  if (!protons.length) return `<p class="muted small">This is a Windows game. To play it here, install Proton in Steam (Library → Tools → Proton Experimental), then reopen the launcher.</p>`;
  const opt = (value: string, label: string) => `<option value="${esc(value)}" ${(g.proton ?? "") === value ? "selected" : ""}>${esc(label)}</option>`;
  return `<label>Run with Proton <select id="g-proton">${opt("", `Newest (${protons[0].name})`)}${protons.map((p) => opt(p.path, p.name)).join("")}${opt("off", "Don't use Proton")}</select></label>
    <p class="muted small">Windows game: it plays through Proton, with its own Windows folder for saves and settings.</p>`;
}

function libraryView(): string {
  const g = data.games.find((x) => x.id === selected);
  if (!g) {
    const recent = visibleGames().filter((x) => x.last_played).sort((a, b) => (b.last_played ?? 0) - (a.last_played ?? 0)).slice(0, 8);
    const all = visibleGames().sort(bySetting);
    const hidden = data.games.length - all.length;
    if (!all.length) {
      return `<div class="empty"><h1>Your library is empty</h1><p class="muted">Bring in your Steam games, Minecraft and anything else you play, or grab a free game from the store.</p>
        <div class="row"><button class="btn primary" data-go="add">Add games</button><button class="btn" data-go="store">Browse the store</button></div></div>`;
    }
    const grid = (list: Game[]) => `<div class="grid">${list.map((x) => `<button class="card" data-pick="${esc(x.id)}">${tile(x)}<b>${esc(x.name)}</b><small>${esc(badge(x))}</small></button>`).join("")}</div>`;
    return `${recent.length ? `<h2>Recently played</h2>${grid(recent)}` : ""}<h2>All games <span class="muted small">${all.length}</span></h2>${grid(all)}${hidden ? `<p class="muted small">${hidden} game${hidden === 1 ? " is" : "s are"} hidden by the content filter (Settings).</p>` : ""}${steamMissingHtml()}`;
  }
  const kindText = { steam: "Steam game: starts through Steam", web: "Browser game: plays in a launcher window", link: "Opens with its link", app: osName === "linux" && /\.(exe|bat|msi)$/i.test(g.target) ? "Windows game: plays with Proton" : "Program on this computer" }[g.kind];
  return `<div class="hero">${tile(g, true)}
    <div class="hero-info">
      <h1>${esc(g.name)}</h1>
      <p class="muted">${esc(kindText)}</p>
      <div class="row">
        <button class="btn primary big" id="play">▶ Play</button>
        <button class="btn" id="fav">${g.favorite ? "★ Favorite" : "☆ Favorite"}</button>
        ${g.source === "store" ? `<button class="btn" id="g-store">Store page</button>` : ""}
        <button class="btn" id="back">All games</button>
      </div>
      <p class="muted small">${g.kind === "app" && data.settings.show_playtime !== false ? esc(hours(g.playtime)) : ""}${g.last_played ? `${g.kind === "app" ? " · " : ""}last played ${new Date(g.last_played * 1000).toLocaleDateString()}` : ""}</p>
    </div></div>
    ${storeIdOf(g.id) || g.kind === "steam" ? `<nav class="game-tabs"><button data-gtab="overview" class="${gameTab === "overview" ? "on" : ""}">Overview</button><button data-gtab="achievements" class="${gameTab === "achievements" ? "on" : ""}">Achievements</button></nav>` : ""}
    ${gameTab === "achievements" && storeIdOf(g.id) ? `<section class="panel">${achievementsHtml(achievementsFor(storeIdOf(g.id)!, render))}</section>` : gameTab === "achievements" && g.kind === "steam" ? `<section class="panel">${steamAchievementsHtml(steamAchievementsFor(g.target, render))}</section>` : storeInfo(g)}
    <details class="panel"><summary>Game settings</summary>
      <label>Name <input id="g-name" value="${esc(g.name)}" /></label>
      ${g.kind === "app" ? `<label>Program <input id="g-target" value="${esc(g.target)}" /></label><label>Launch options <input id="g-args" value="${esc(g.args.join(" "))}" placeholder="like -fullscreen" /></label>` : ""}
      ${g.kind === "app" && osName === "linux" && /\.(exe|bat|msi)$/i.test(g.target) ? protonPicker(g) : ""}
      ${g.kind === "link" || g.kind === "web" ? `<label>Link <input id="g-target" value="${esc(g.target)}" /></label>` : ""}
      <label>Picture (link) <input id="g-image" value="${esc(g.image?.startsWith("data:") ? "" : (g.image ?? ""))}" placeholder="${g.image?.startsWith("data:") ? "A picture from your computer" : "https://…"}" /></label>
      <div class="row tight"><button class="btn small" id="g-pic-file">Choose a picture from your computer</button>${g.image ? `<button class="btn small" id="g-pic-clear">Remove picture</button>` : ""}</div>
      <div class="row"><button class="btn primary" id="g-save">Save</button><button class="btn danger" id="g-remove">Remove from library</button>${g.source === "store" ? `<button class="btn danger" id="g-delete-files">Delete game files</button>` : ""}</div>
      <p class="muted small">Removing it only takes it out of this launcher. The game itself stays installed.${g.source === "store" ? " Delete game files also removes what the store downloaded, to free up space." : ""}</p>
    </details>`;
}

/** The store game whose page is open (null: the store's list). */
let storePage: string | null = null;
const pageCtx = (g: CatalogGame): PageCtx => ({
  os: osName as "windows" | "macos" | "linux",
  downloadButton,
  ratingLabel,
  playtimeSeconds: ownedOf(g)?.playtime ?? 0,
  render,
  toast,
});
let storeCache: { catalog: CatalogGame[] } | null = null;
/** The library game for a store game: the one the store downloaded, or one you added yourself with the same name. */
const simple = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, "");
function ownedOf(g: { id: string; name: string }): Game | undefined {
  return data.games.find((x) => x.id === `store-${g.id}`) ?? data.games.find((x) => x.kind !== "web" && simple(x.name) === simple(g.name));
}
/** Proton versions installed (Linux only; newest first). */
let protons: { name: string; path: string }[] = [];
/** The file to download for this computer: its own, or on Linux the Windows one when Proton is installed. */
function fileFor<T>(files: Partial<Record<"windows" | "macos" | "linux", T>> | undefined): { file: T | undefined; proton: boolean } {
  const os = osName as "windows" | "macos" | "linux";
  const own = files?.[os];
  if (own || os !== "linux" || !protons.length) return { file: own, proton: false };
  return { file: files?.windows, proton: !!files?.windows };
}
let osName = "linux";
async function loadStore() {
  if (storeCache) return storeCache;
  const catalog: CatalogGame[] = [];
  try {
    const r = await fetch(`${GAMES_SITE}/api/launcher/store`);
    const b = await r.json();
    catalog.push(...(b.catalog ?? []));
  } catch {}
  storeCache = { catalog };
  return storeCache;
}

function storeView(): string {
  if (!storeCache) {
    void loadStore().then(render);
    return `<p class="muted">Loading the store…</p>`;
  }
  const page = storePage ? storeCache.catalog.find((g) => g.id === storePage) : null;
  if (page) return gamePage(page, pageCtx(page));
  const shown = storeCache.catalog.filter((g) => allowed(g.rating));
  const hidden = storeCache.catalog.length - shown.length;
  const os = osName as "windows" | "macos" | "linux";
  const words = (g: { name: string; genre?: string; description?: string; tagline?: string; by?: string; tags?: string[]; studio?: { name: string } | null }) =>
    esc(`${g.name} ${g.genre ?? ""} ${g.tagline ?? ""} ${g.description ?? ""} ${g.studio?.name ?? g.by ?? ""} ${(g.tags ?? []).join(" ")}`.toLowerCase());
  return `<h1>Store <span class="pill">Every game is free</span></h1>
    <input type="search" id="store-search" class="store-search" placeholder="Search games" value="${esc(storeSearch)}" />
    <p class="muted" id="store-none" hidden>No games match that.</p>
    ${storeCache.catalog.length ? "" : `<p class="muted">Couldn't reach Jace Games. Check your internet.</p>`}
    <div class="grid">${shown
      .map((g) => {
        void os;
        return `<div class="card" data-search="${words(g)}"><div class="art clickable" data-storegame="${esc(g.id)}">${g.image ? `<img src="${esc(g.image)}" alt="" loading="lazy" onerror="this.remove()" />` : ""}<span>${esc(initials(g.name))}</span></div><b class="clickable" data-storegame="${esc(g.id)}">${esc(g.name)}</b><small>${esc(g.genre)} · ${esc(ratingLabel(g.rating))}${g.studio ? ` · ${esc(g.studio.name)}` : g.by ? ` · ${esc(g.by)}` : ""}</small><small class="desc">${esc(g.tagline || g.description)}</small>
          <div class="row tight">${downloadButton(g)}<button class="btn small" data-storegame="${esc(g.id)}">Details</button></div></div>`;
      })
      .join("") || `<p class="muted">Nothing here right now.</p>`}</div>
    ${hidden ? `<p class="muted small">${hidden} game${hidden === 1 ? " is" : "s are"} hidden by the content filter (Settings).</p>` : ""}
    ${steamStoreHtml()}
    <p class="muted small">Downloads go to your downloads folder (Settings). Games that come as a zip or AppImage go straight into your library; installers open for you.</p>`;
}

/** The Store's Steam section: buy and get Steam games in Steam's store; they show up in your library. */
function steamStoreHtml(): string {
  loadSteamState();
  return `<h2>Steam games</h2><div class="panel steam-panel"><p>Get games from Steam's store. Once they're installed in Steam, they show up in your library here, and you play them from the launcher.</p>
    <div class="row tight"><button class="btn small primary" data-steamstore>Open the Steam store</button>${steamState && !steamState.installed ? getSteamButton() : ""}</div></div>`;
}

/** Store downloads in progress, by game id. */
const progress = new Map<string, { state: string; got: number; total: number; kind?: string; error?: string; speed?: number; file?: string; version?: string; spec?: unknown; started?: number }>();
const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
const left = (secs: number) => (secs < 60 ? `${Math.max(1, Math.round(secs))} s` : secs < 3600 ? `${Math.round(secs / 60)} min` : `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min`);
/** The download area for a game (redrawn on its own while downloading, so the page doesn't jump). */
function downloadButton(g: CatalogGame, version?: StoreVersion): string {
  return `<span class="dl-slot" data-dlslot="${esc(g.id)}" data-dlver="${esc(version?.id ?? "")}">${downloadInner(g, version)}</span>`;
}
function downloadInner(g: CatalogGame, version?: StoreVersion): string {
  const os = osName as "windows" | "macos" | "linux";
  const v = version ?? g.latest ?? undefined;
  const pick = v ? fileFor(v.files) : fileFor(g.downloads as Partial<Record<"windows" | "macos" | "linux", string>>);
  const dl = v ? (pick.file as { url?: string } | undefined)?.url : (pick.file as string | undefined);
  const p = progress.get(g.id);
  const direct = dl || (!v && g.github);
  if (!direct) return `<span class="muted small">${os === "linux" && (v?.files.windows || g.downloads.windows) ? "Windows only: install Proton in Steam to play it here" : "Not for this computer"}</span>`;
  const id = esc(g.id);
  if (p && ["resolving", "downloading", "unpacking", "paused"].includes(p.state)) {
    const pct = p.total ? Math.min(100, (p.got / p.total) * 100) : 0;
    const paused = p.state === "paused";
    const status =
      p.state === "resolving" ? "Finding the file…" : p.state === "unpacking" ? "Unpacking…" : paused ? "Paused" : p.total ? `${pct.toFixed(1)}%` : "Downloading";
    const details = [
      p.total ? `${mb(p.got)} of ${mb(p.total)}` : p.got ? mb(p.got) : "",
      !paused && p.speed ? `${mb(p.speed)}/s` : "",
      !paused && p.speed && p.total > p.got ? `${left((p.total - p.got) / p.speed)} left` : "",
    ].filter(Boolean).join(" · ");
    const sub = [p.version ? `Version ${esc(p.version)}` : "", p.file ? esc(p.file) : ""].filter(Boolean).join(" · ");
    const buttons = p.state === "downloading" ? `<button class="btn small" data-dlpause="${id}">Pause</button><button class="btn small" data-dlcancel="${id}">Cancel</button>` : paused ? `<button class="btn small primary" data-dlresume="${id}">Resume</button><button class="btn small" data-dlcancel="${id}">Cancel</button>` : "";
    return `<span class="dl dl-full"><span class="dl-top"><b>${status}</b><small>${details}</small></span><span class="dl-bar"><i style="width:${p.state === "downloading" || paused ? pct : 100}%"></i></span>${sub ? `<small class="muted">${sub}</small>` : ""}<span class="row tight">${buttons}</span></span>`;
  }
  if (p?.state === "cancelled") progress.delete(g.id);
  const owned = ownedOf(g);
  const isOld = version && g.latest && version.id !== g.latest.id;
  if (owned && !isOld && (!p || p.state === "done" || p.state === "cancelled")) {
    return `<span class="row tight"><button class="btn small primary" data-storeplay="${esc(owned.id)}">▶ Play</button><small class="muted">In your library${owned.playtime ? ` · ${esc(hours(owned.playtime))}` : ""}</small></span>`;
  }
  if (p?.state === "done") return `<span class="muted small">${p.kind === "installed" ? "Downloaded ✓" : p.kind === "installer" ? "Installer opened" : "Saved ✓"}</span>`;
  void os;
  const old = version && g.latest && version.id !== g.latest.id;
  return `<button class="btn small ${old ? "" : "primary"}" data-download="${esc(g.id)}" ${v ? `data-version="${esc(v.id)}"` : ""}>${p?.state === "error" ? "Try again" : old ? `Download ${esc(version.version)}` : "Download (free)"}</button>`;
}
const ratingLabel = (r: string) => ({ everyone: "Everyone", teen: "Teen", mature: "Mature", violent: "Violent" })[r] ?? "Not rated";

/** The store's search (kept while you look at game pages). */
let storeSearch = "";
function applyStoreSearch() {
  const w = storeSearch.toLowerCase().split(/\s+/).filter(Boolean);
  let any = false;
  document.querySelectorAll<HTMLElement>("[data-search]").forEach((c) => {
    const ok = w.every((x) => c.dataset.search!.includes(x));
    c.hidden = !ok;
    any ||= ok;
  });
  const none = document.getElementById("store-none");
  if (none) none.hidden = any;
}
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== "store-search") return;
  storeSearch = t.value;
  applyStoreSearch();
});

/** Redraws just this game's download areas (the list card, and its page). */
function paintDownload(id: string) {
  const g = storeCache?.catalog.find((x) => x.id === id);
  if (!g) return;
  document.querySelectorAll<HTMLElement>(`[data-dlslot="${CSS.escape(id)}"]`).forEach((el) => {
    const v = el.dataset.dlver ? g.versions?.find((x) => x.id === el.dataset.dlver) : undefined;
    el.innerHTML = downloadInner(g, v);
  });
}

let gameTab: "overview" | "achievements" = "overview";
/** A store game in the library: its tagline, screenshots and latest version, from the store. */
function storeInfo(g: Game): string {
  if (g.source !== "store") return "";
  if (!storeCache) {
    void loadStore().then(render);
    return "";
  }
  const s = storeCache.catalog.find((x) => `store-${x.id}` === g.id);
  if (!s) return "";
  const shots = (s.screenshots ?? []).slice(0, 4);
  return `<section class="panel lib-store">
    <p>${esc(s.tagline || s.description)}</p>
    ${shots.length ? `<div class="gp-shots">${shots.map((u) => `<img src="${esc(u)}" alt="" loading="lazy" class="lib-shot" data-storegame="${esc(s.id)}" />`).join("")}</div>` : ""}
    <small class="muted">${esc(s.genre)} · ${esc(ratingLabel(s.rating))}${s.latest ? ` · newest version ${esc(s.latest.version)}` : ""}${s.studio ? ` · by ${esc(s.studio.name)}` : s.by ? ` · by ${esc(s.by)}` : ""}</small>
  </section>`;
}

let foundCache: Found[] | null = null;
function addView(): string {
  if (!foundCache) void api.detect().then((f) => ((foundCache = f), render())).catch(() => ((foundCache = []), render()));
  const have = new Set(data.games.map((g) => `${g.target}|${g.args.join(" ")}`));
  return `<h1>Add games</h1>
    <div class="cards3">
      <div class="panel"><h3>Steam</h3><p class="muted">Bring in every game you've installed with Steam. They start through Steam, like normal.</p><button class="btn primary" id="steam">Import Steam games</button></div>
      <div class="panel"><h3>Any game or app</h3><p class="muted">Pick a program: a game, an emulator, another launcher, anything.</p><button class="btn primary" id="program">Choose a program…</button></div>
      <div class="panel"><h3>Minecraft</h3><p class="muted">Jace OneClient plays every Minecraft version, with mods, and links your Minecraft account.</p><button class="btn primary" data-go="settings">Set up Minecraft</button></div>
      <div class="panel"><h3>A link</h3><p class="muted">A website game, or another launcher's link (like steam:// or minecraft:).</p><div class="row tight"><input id="link-name" placeholder="Name" /><input id="link-url" placeholder="https://… or app://…" /></div><button class="btn" id="link">Add link</button></div>
    </div>
    <h2>Found on this computer</h2>
    ${foundCache === null ? `<p class="muted">Looking…</p>` : foundCache.length ? `<ul class="found">${foundCache.map((f, i) => `<li><span>${esc(f.name)}</span>${have.has(`${f.target}|${f.args.join(" ")}`) ? `<span class="muted small">In library</span>` : `<button class="btn small" data-found="${i}">Add</button>`}</li>`).join("")}</ul>` : `<p class="muted">Nothing else found. Minecraft, Jace Launcher, Prism, Epic and others show up here when they're installed.</p>`}`;
}

// Jace OneClient: link a Minecraft account and open it (it's its own program; see src-tauri/src/oneclient.rs)
let oneclient: OneClientStatus | null = null;
function refreshOneClient() {
  void api.oneclient().then((s) => {
    const changed = JSON.stringify(s) !== JSON.stringify(oneclient);
    oneclient = s;
    if (changed && (tab === "settings" || tab === "add")) render();
  }).catch(() => {});
}
function minecraftPanel(): string {
  if (!oneclient) {
    refreshOneClient();
    return `<div class="panel"><h3>Minecraft</h3><p class="muted">Looking for Jace OneClient…</p></div>`;
  }
  if (!oneclient.installed)
    return `<div class="panel"><h3>Minecraft</h3><p class="muted">Play Minecraft with <b>Jace OneClient</b>, a free Minecraft launcher. Your friends and messages come from Jace Social. Install it, then link your Minecraft account here.</p>
      <div class="row"><button class="btn primary" data-open="${esc(oneclient.download)}">Get Jace OneClient</button><button class="btn" id="oc-refresh">I've installed it</button></div></div>`;
  const who = oneclient.linked
    ? `Linked Minecraft account: <b>${esc(oneclient.linked.username)}</b>.`
    : `No Minecraft account linked yet. Link one to play and to use Jace Social with Minecraft.`;
  return `<div class="panel"><h3>Minecraft</h3><p class="muted">${who}</p>
    <div class="row"><button class="btn primary" id="oc-open">Open Jace OneClient</button><button class="btn" id="oc-link">${oneclient.linked ? "Change account" : "Link Minecraft account"}</button></div>
    <p class="muted small">Jace OneClient opens on its own. Signing in happens there, with Microsoft; this launcher only sees your Minecraft name.</p></div>`;
}

function settingsView(): string {
  const social = socialConnected();
  const extra = `${minecraftPanel()}
    <section class="panel"><h3>Jace Social</h3><p class="muted">${social ? "Connected: friends, groups and chat work in the launcher." : "Not connected. Connect it from the Friends tab."}</p>${social ? `<button class="btn" id="so-disconnect">Disconnect Jace Social</button>` : `<button class="btn" data-tab="friends">Go to Friends</button>`}</section>
    <section class="panel"><h3>Jace account</h3><p class="muted">Signed in as <b>${esc(me?.username ?? "")}</b>. You need a Jace account to use the launcher and its store.</p><button class="btn" id="sign-out">Sign out</button></section>
    <section class="panel"><h3>About</h3><p class="muted" id="about">Jace Games Launcher</p>
      <div class="row"><button class="btn" data-open="https://github.com/${REPO}">Source on GitHub</button><button class="btn" data-open="${GAMES_SITE}">game.jace.company</button><button class="btn" data-open="https://gameworks.jace.company">Publish a game</button></div></section>`;
  return settingsHtml({ data, save, toast, render, extra, version: appVersion });
}

function render() {
  const tabs: [typeof tab, string][] = [["library", "Library"], ["store", "Store"], ["friends", "Friends"], ["groups", "Groups"], ["add", "Add games"], ["settings", "Settings"]];
  // A chat belongs to the tab it was opened in.
  if (tab !== lastTab) closeChat();
  lastTab = tab;
  const stats = { games: data.games.length, hours: hours(data.games.reduce((n, g) => n + g.playtime, 0)) };
  root.innerHTML = `<header class="top" data-tauri-drag-region><div class="brand" data-tauri-drag-region><span class="logo">J</span> Jace <b>Games</b></div>
      <nav>${tabs.map(([t, l]) => `<button data-tab="${t}" class="${tab === t ? "on" : ""}">${l}</button>`).join("")}</nav>
      <div id="playing" class="playing" data-tauri-drag-region></div>${me ? `<button class="me ${tab === "profile" ? "on" : ""}" data-tab="profile" title="Your profile">${me.picture ? `<img src="${esc(me.picture)}" alt="" />` : `<span class="logo">${esc(me.username[0]?.toUpperCase() ?? "J")}</span>`}${esc(me.username)}</button>` : ""}
      <div class="win"><button id="w-min" title="Minimize" aria-label="Minimize">&#8211;</button><button id="w-max" title="Maximize" aria-label="Maximize">&#9633;</button><button id="w-close" class="x" title="Close" aria-label="Close">&#10005;</button></div></header>
    <div class="body">${tab === "library" ? sidebar() : ""}<main class="main ${tab === "friends" || tab === "groups" ? "flush" : ""}">${
      tab === "library" ? libraryView() : tab === "store" ? storeView() : tab === "friends" ? friendsView(render) : tab === "groups" ? groupsView(render) : tab === "profile" ? gamesProfileView(render, stats) : tab === "add" ? addView() : settingsView()
    }</main></div>
    <div id="update"></div>`;
  wire();
  if (tab === "store" && storeSearch) applyStoreSearch();
  updateBanner();
  void showPlaying();
}

async function showPlaying() {
  const p = await api.nowPlaying().catch(() => null);
  const el = document.getElementById("playing");
  if (el) el.innerHTML = p ? `Playing <b>${esc(p.name)}</b> · <button class="link" id="ov">Overlay</button> · <button class="link" data-stopgame>Stop game</button>` : "";
  document.getElementById("ov")?.addEventListener("click", () => void api.overlay());
  // The running game's own page: Play becomes Stop.
  const playBtn = document.getElementById("play");
  if (p && playBtn && selected === p.id) {
    playBtn.textContent = "■ Stop";
    playBtn.dataset.stopgame = "";
  }
  document.querySelectorAll<HTMLElement>("[data-stopgame]").forEach((b) => b.addEventListener("click", (e) => void stopGame(b, e)));
}

/** Stops the running game (click twice, so it isn't closed by accident). */
async function stopGame(b: HTMLElement, e: Event) {
  e.stopImmediatePropagation();
  if (b.dataset.sure !== "1") {
    const was = b.textContent;
    b.dataset.sure = "1";
    b.textContent = "Click again to stop it";
    setTimeout(() => ((b.dataset.sure = ""), b.isConnected && b.textContent === "Click again to stop it" && (b.textContent = was)), 4000);
    return;
  }
  b.textContent = "Stopping…";
  try {
    await invoke("close_game");
    toast("Game stopped.");
  } catch (err) {
    toast(String(err), true);
  }
  setTimeout(() => render(), 1500);
}

function wire() {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
  // Our own title bar: drag it to move the window; double-click to maximize.
  const w = getCurrentWindow();
  $("w-min")?.addEventListener("click", () => void w.minimize());
  $("w-max")?.addEventListener("click", () => void w.toggleMaximize());
  $("w-close")?.addEventListener("click", () => void w.close());
  root.querySelector(".top")?.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement).closest("[data-tauri-drag-region]") === e.target) void w.toggleMaximize();
  });
  wireSocial(render, toast);
  root.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => ((tab = b.dataset.tab as typeof tab), render())));
  root.querySelectorAll<HTMLElement>("[data-go]").forEach((b) => b.addEventListener("click", () => ((tab = b.dataset.go as typeof tab), render())));
  root.querySelectorAll<HTMLElement>("[data-pick]").forEach((b) => b.addEventListener("click", () => ((selected = b.dataset.pick!), (tab = "library"), render())));
  root.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => b.addEventListener("click", () => void api.open(b.dataset.open!)));
  const search = $<HTMLInputElement>("search");
  search?.addEventListener("input", () => {
    query = search.value;
    const pos = search.selectionStart;
    render();
    const again = $<HTMLInputElement>("search");
    again?.focus();
    again?.setSelectionRange(pos, pos);
  });
  const g = data.games.find((x) => x.id === selected);
  $("play")?.addEventListener("click", (e) => {
    if ((e.currentTarget as HTMLElement).dataset.stopgame !== undefined) return; // it's the Stop button now
    if (g) void play(g);
  });
  $("back")?.addEventListener("click", () => ((selected = null), render()));
  $("fav")?.addEventListener("click", async () => {
    if (!g) return;
    g.favorite = !g.favorite;
    await save();
    render();
  });
  $("g-save")?.addEventListener("click", async () => {
    if (!g) return;
    g.name = $<HTMLInputElement>("g-name")!.value.trim() || g.name;
    const t = $<HTMLInputElement>("g-target");
    if (t) g.target = t.value.trim() || g.target;
    const a = $<HTMLInputElement>("g-args");
    if (a) g.args = a.value.match(/"[^"]*"|\S+/g)?.map((x) => x.replace(/^"|"$/g, "")) ?? [];
    // A picture from the computer stays unless a link is typed in.
    const pr = $<HTMLSelectElement>("g-proton");
    if (pr) g.proton = pr.value || null;
    const link = $<HTMLInputElement>("g-image")!.value.trim();
    if (link || !g.image?.startsWith("data:")) g.image = link || null;
    await save();
    toast("Saved.");
    render();
  });
  root.querySelectorAll<HTMLElement>("[data-steamstore]").forEach((b) => b.addEventListener("click", () => void invoke("steam_store").catch((e) => toast(String(e), true))));
  root.querySelectorAll<HTMLElement>("[data-getsteam]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (gettingSteam) return;
      const here = steamState?.can_install;
      gettingSteam = !!here;
      render();
      try {
        const done = await invoke<boolean>("steam_get");
        if (done) {
          toast("Steam is installed. Open it once to sign in, then your games show up here.");
          steamState = null;
          steamMissing = undefined;
        } else toast("Steam's download page opened in your browser. Install it, then come back here.");
      } catch (e) {
        toast(String(e), true);
      }
      gettingSteam = false;
      render();
    }),
  );
  root.querySelectorAll<HTMLElement>("[data-steamhide]").forEach((b) =>
    b.addEventListener("click", () => {
      localStorage.setItem("steam-hidden", JSON.stringify([...new Set([...steamHidden(), b.dataset.steamhide!])]));
      render();
    }),
  );
  root.querySelectorAll<HTMLElement>("[data-steamunhide]").forEach((b) =>
    b.addEventListener("click", () => {
      localStorage.removeItem("steam-hidden");
      render();
    }),
  );
  root.querySelectorAll<HTMLElement>("[data-steaminstall]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await invoke("steam_install", { appid: b.dataset.steaminstall });
        toast("Steam's install box is opening. Once it's installed, the game shows up here by itself.");
        b.textContent = "Installing in Steam…";
        (b as HTMLButtonElement).disabled = true;
        watchSteamInstall();
      } catch (e) {
        toast(String(e), true);
      }
    }),
  );
  root.querySelectorAll<HTMLElement>("[data-gtab]").forEach((b) => b.addEventListener("click", () => ((gameTab = b.dataset.gtab as typeof gameTab), render())));
  $("g-store")?.addEventListener("click", () => {
    if (!g) return;
    tab = "store";
    storePage = g.id.replace(/^store-/, "");
    render();
  });
  $("g-pic-file")?.addEventListener("click", async () => {
    if (!g) return;
    const file = await pickFile({ title: "Choose a picture", filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] }).catch(() => null);
    if (!file) return;
    try {
      g.image = await invoke<string>("picture_from_file", { path: String(file) });
      await save();
      toast("Picture set.");
      render();
    } catch (e) {
      toast(String(e), true);
    }
  });
  $("g-pic-clear")?.addEventListener("click", async () => {
    if (!g) return;
    g.image = null;
    await save();
    render();
  });
  $("g-delete-files")?.addEventListener("click", async () => {
    if (!g || !confirm(`Delete ${g.name}'s files from your computer? This frees up space and can't be undone.`)) return;
    try {
      data = await invoke<Data>("delete_game_files", { id: g.id });
      selected = null;
      toast(`${g.name} was deleted.`);
      render();
    } catch (e) {
      toast(String(e), true);
    }
  });
  $("g-remove")?.addEventListener("click", async () => {
    if (!g || !confirm(`Remove ${g.name} from the launcher? The game stays installed.`)) return;
    data.games = data.games.filter((x) => x.id !== g.id);
    selected = null;
    await save();
    render();
  });
  $("oc-refresh")?.addEventListener("click", () => ((oneclient = null), render()));
  $("oc-open")?.addEventListener("click", () => void api.openOneClient(false).catch((e) => toast(String(e), true)));
  $("oc-link")?.addEventListener("click", async () => {
    try {
      await api.openOneClient(true);
      toast("Jace OneClient is open. Sign in with Microsoft there; this page updates when you're done.");
      // Check back for the linked account while the sign-in happens in Jace OneClient
      let tries = 0;
      const poll = setInterval(() => {
        refreshOneClient();
        if (++tries >= 60 || oneclient?.linked) clearInterval(poll);
      }, 5000);
    } catch (e) {
      toast(String(e), true);
    }
  });
  $("steam")?.addEventListener("click", () => void importSteam());
  $("program")?.addEventListener("click", () => void addProgram());
  $("link")?.addEventListener("click", async () => {
    const name = $<HTMLInputElement>("link-name")!.value.trim();
    const url = $<HTMLInputElement>("link-url")!.value.trim();
    if (!name || !/^[a-z][a-z0-9+.-]*:/i.test(url)) return toast("Give it a name and a link (like https://… or minecraft:).", true);
    data = await api.add([newGame({ name, kind: /^https?:/i.test(url) ? "web" : "link", target: url })]);
    toast(`Added ${name}.`);
    render();
  });
  root.querySelectorAll<HTMLElement>("[data-found]").forEach((b) => b.addEventListener("click", () => foundCache && void addFound(foundCache[Number(b.dataset.found)])));
  if (tab === "settings") wireSettings({ data, save, toast, render, extra: "", version: appVersion });
  if (tab === "profile") wireGamesProfile(render);
  // Store game pages.
  root.querySelectorAll<HTMLElement>("[data-storegame]").forEach((b) => b.addEventListener("click", () => ((tab = "store"), (storePage = b.dataset.storegame!), render(), root.scrollTo?.(0, 0))));
  const pg = tab === "store" && storePage ? storeCache?.catalog.find((x) => x.id === storePage) : null;
  if (pg) wireGamePage(root, pg, { ...pageCtx(pg), back: () => ((storePage = null), render()) });
  $("sign-out")?.addEventListener("click", async () => {
    await api.signOut();
    me = null;
    signInView();
  });
  void api.info().then((i) => {
    const a = $("about");
    if (a) a.textContent = `Jace Games Launcher ${i.version} (${i.os}). Free and open source.`;
  });
}

// ---------- setup wizard (styled like Jace Launcher's) ----------

function setupView(s: SetupState) {
  let step = 0;
  let dir = s.default_dir;
  const opts = Object.fromEntries(s.options.map(([k, , on]) => [k, on]));
  const draw = (error = "") => {
    const steps = [
      `<div class="wiz-head"><span class="logo big">J</span><div><h1>${s.upgrade ? "Update" : "Welcome to"} Jace Games Launcher</h1><p class="muted">This sets up <b>Jace Games Launcher ${esc(s.version)}</b> on your computer.</p></div></div>
       <p>The next steps will:</p><ul><li>${s.os === "macos" ? "Put it in your Applications folder" : "Copy it to a folder on your computer"}</li>${s.options.length ? "<li>Add shortcuts so you can find it</li>" : ""}<li>Open it, ready to bring in your games</li></ul>
       <p class="muted small">No admin password needed. Your games aren't moved or changed.</p>`,
      `<h1>Where to install</h1><label>Install Jace Games Launcher to:<div class="row tight"><input id="w-dir" value="${esc(dir)}" /><button class="btn" id="w-browse">Browse…</button></div></label>
       ${s.options.map(([k, label]) => `<label class="check"><input type="checkbox" data-opt="${esc(k)}" ${opts[k] ? "checked" : ""} /> ${esc(label)}</label>`).join("")}
       ${s.os === "macos" ? `<p class="muted small">Mac apps normally live in Applications.</p>` : ""}`,
      `<h1>Installing…</h1><div class="bar"><i></i></div><p class="muted">Copying files and adding shortcuts.</p>`,
    ];
    root.innerHTML = `<div class="wizard"><div class="wiz-card">${steps[step]}${error ? `<p class="error">${esc(error)}</p>` : ""}
      <div class="wiz-foot"><span class="muted small">Step ${step + 1} of 3</span><div class="row tight">
        ${step === 1 ? `<button class="btn" id="w-back">Back</button>` : ""}
        ${step < 2 ? `<button class="btn primary" id="w-next">${step === 1 ? (s.upgrade ? "Update" : "Install") : "Next"}</button>` : ""}
      </div></div></div></div>`;
    document.getElementById("w-back")?.addEventListener("click", () => ((step = 0), draw()));
    document.getElementById("w-browse")?.addEventListener("click", async () => {
      const d = await pickFile({ directory: true, title: "Install to" }).catch(() => null);
      if (d && !Array.isArray(d)) ((dir = String(d)), draw());
    });
    document.querySelectorAll<HTMLInputElement>("[data-opt]").forEach((c) => c.addEventListener("change", () => (opts[c.dataset.opt!] = c.checked)));
    document.getElementById("w-next")?.addEventListener("click", async () => {
      if (step === 0) return ((step = 1), draw());
      dir = (document.getElementById("w-dir") as HTMLInputElement).value.trim() || dir;
      step = 2;
      draw();
      try {
        await api.install(dir, !!opts.menu, !!opts.desktop);
      } catch (e) {
        step = 1;
        draw(String(e));
      }
    });
  };
  draw();
}

function uninstallView() {
  root.innerHTML = `<div class="wizard"><div class="wiz-card"><div class="wiz-head"><span class="logo big">J</span><div><h1>Uninstall Jace Games Launcher?</h1><p class="muted">Your games stay installed. Only the launcher goes.</p></div></div>
    <label class="check"><input type="checkbox" id="u-lib" /> Also forget my library and settings</label>
    <div class="wiz-foot"><span></span><div class="row tight"><button class="btn" id="u-no">Cancel</button><button class="btn danger" id="u-yes">Uninstall</button></div></div></div></div>`;
  document.getElementById("u-no")?.addEventListener("click", () => window.close());
  document.getElementById("u-yes")?.addEventListener("click", () => void api.uninstall((document.getElementById("u-lib") as HTMLInputElement).checked));
}

// ---------- Jace sign-in (required) ----------

function signInView(note = "") {
  root.innerHTML = `<div class="wizard"><div class="wiz-card"><div class="wiz-head"><span class="logo big">J</span><div><h1>Sign in with Jace</h1><p class="muted">You need a Jace account to use Jace Games Launcher and its store. Every game in the store is free.</p></div></div>
    ${note ? `<p class="error">${esc(note)}</p>` : ""}
    <p class="muted small" id="si-wait" hidden>Finish signing in in your browser, then come back here.</p>
    <div class="wiz-foot"><button class="link" id="si-make">Make a Jace account</button><button class="btn primary" id="si-go">Sign in with Jace</button></div></div></div>`;
  document.getElementById("si-make")?.addEventListener("click", () => void api.open("https://jace.company/sign-up"));
  document.getElementById("si-go")?.addEventListener("click", async () => {
    const go = document.getElementById("si-go") as HTMLButtonElement;
    go.disabled = true;
    go.textContent = "Waiting for Jace…";
    document.getElementById("si-wait")!.hidden = false;
    try {
      me = await api.signIn();
      await openLibrary();
    } catch (e) {
      signInView(String(e));
    }
  });
}

// ---------- updates ----------

type UpdateInfo = { current: string; latest: string; available: boolean; notes: string; page: string; file: string | null };
/** The update waiting to be installed (shown as a banner), and how installing it is going. */
let update: UpdateInfo | null = null;
let updateState: { state: string; got: number; total: number; error?: string | null } | null = null;

function updateBanner() {
  const el = document.getElementById("update");
  if (!el) return;
  if (!update?.available) return void (el.innerHTML = "");
  const st = updateState;
  const pct = st?.total ? Math.round((st.got / st.total) * 100) : 0;
  const body =
    st?.state === "downloading"
      ? `Downloading ${esc(update.latest)}… <span class="dl-bar inline"><i style="width:${st.total ? pct : 30}%"></i></span>`
      : st?.state === "installing"
        ? "Installing the update…"
        : st?.state === "restarting"
          ? "Restarting with the new version…"
          : `Jace Games Launcher ${esc(update.latest)} is out.${st?.state === "error" ? ` <span class="error">${esc(st.error ?? "")}</span>` : ""}
             <button class="btn small primary" id="up-now">${st?.state === "error" ? "Try again" : "Update now"}</button>
             <button class="link" id="up-notes">What's new</button><button class="link" id="up-later">Later</button>`;
  el.innerHTML = `<div class="update">${body}</div>`;
  document.getElementById("up-now")?.addEventListener("click", () => {
    updateState = { state: "downloading", got: 0, total: 0 };
    updateBanner();
    void invoke("update_install");
  });
  document.getElementById("up-notes")?.addEventListener("click", () => update && void api.open(update.page));
  document.getElementById("up-later")?.addEventListener("click", () => (el.innerHTML = ""));
}

/** Checks for a newer launcher; tells you with a banner and (once per version) a desktop notification. */
async function checkUpdate(fromButton = false): Promise<UpdateInfo | null> {
  try {
    const u = await invoke<UpdateInfo>("update_check");
    update = u;
    updateBanner();
    if (u.available && !fromButton) {
      let told = "";
      try {
        told = localStorage.getItem("jgl-update-told") ?? "";
      } catch {}
      if (told !== u.latest) {
        void invoke("notify", { title: "An update is available", body: `Jace Games Launcher ${u.latest} is out. Open the launcher to update.` });
        try {
          localStorage.setItem("jgl-update-told", u.latest);
        } catch {}
      }
    }
    return u;
  } catch (e) {
    if (fromButton) toast(String(e), true);
    return null;
  }
}

// ---------- start ----------

async function start() {
  const s = await api.setup().catch(() => null);
  if (s?.uninstall) return uninstallView();
  if (s?.needed) return setupView(s);
  const auth = await api.auth().catch(() => ({ user: null }) as { user: null; banned?: boolean });
  if (!auth.user) return signInView("banned" in auth && auth.banned ? "This Jace account is banned." : "");
  me = auth.user;
  await openLibrary();
}

let presenceTimer = 0;
let lastTab: Tab = "library";
async function openLibrary() {
  data = await api.library();
  const info = await api.info().catch(() => ({ os: "linux", version: "" }));
  osName = info.os;
  if (osName === "linux") protons = await invoke<{ name: string; path: string }[]>("proton_versions").catch(() => []);
  appVersion = info.version;
  applyLook(data.settings);
  setChatSounds(data.settings.chat_sounds !== false);
  tab = (["library", "store", "friends"].includes(data.settings.start_tab ?? "") ? data.settings.start_tab : "library") as Tab;
  document.documentElement.addEventListener("settings-changed", () => {
    steamMissing = undefined; // the Steam key may have changed
    applyLook(data.settings);
    setChatSounds(data.settings.chat_sounds !== false);
  });
  // Store downloads: progress, and games that can go straight in the library.
  void listen<{ id: string; state: string; got: number; total: number; run?: string; kind?: string; error?: string }>("download-progress", async (e) => {
    const p = e.payload;
    const was = progress.get(p.id);
    progress.set(p.id, { ...was, state: p.state, got: p.got || (p.state === "resolving" ? (was?.got ?? 0) : 0), total: p.total || (p.state === "resolving" ? (was?.total ?? 0) : 0), kind: p.kind, error: p.error, speed: (p as { speed?: number }).speed, file: (p as { file?: string }).file ?? was?.file });
    const g = storeCache?.catalog.find((x) => x.id === p.id);
    if (p.state === "error") toast(`${g?.name ?? "Download"}: ${p.error}`, true);
    if (p.state === "page") toast(`${g?.name ?? "That game"} doesn't have a direct download, so its download page opened in your browser.`);
    if (p.state === "done" && g?.published) void fetch(`${GAMES_SITE}/api/launcher/games/${g.id}/downloaded`, { method: "POST" }).catch(() => {});
    if (p.state === "done" && g) {
      if (p.kind === "installed" && p.run && data.settings.auto_add !== false) {
        data = await api.add([newGame({ id: `store-${g.id}`, name: g.name, kind: "app", target: p.run, source: "store", image: g.image ?? null, rating: g.rating, first_run: (p as { first_run?: string | null }).first_run ?? null })]);
        toast(`${g.name} is in your library. Have fun!`);
      } else if (p.kind === "installer") toast(`${g.name}'s installer opened. When it's done, add the game with Add games → Choose a program.`);
      else toast(`${g.name} was saved to your downloads folder.`);
    }
    // Only the download area changes, so the page doesn't jump or flash.
    if (p.state === "done" && tab !== "store") render();
    else paintDownload(p.id);
  });
  // Store downloads: start, pause, resume, cancel (one listener, since download areas redraw on their own).
  document.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-download],[data-dlpause],[data-dlresume],[data-dlcancel],[data-storeplay]");
    if (!b) return;
    if (b.dataset.storeplay) {
      const owned = data.games.find((x) => x.id === b.dataset.storeplay);
      if (owned) void play(owned);
      return;
    }
    if (b.dataset.dlpause) return void invoke("download_control", { id: b.dataset.dlpause, action: "pause" });
    if (b.dataset.dlcancel) {
      void invoke("download_control", { id: b.dataset.dlcancel, action: "cancel" });
      progress.delete(b.dataset.dlcancel);
      return paintDownload(b.dataset.dlcancel);
    }
    const resume = b.dataset.dlresume ? progress.get(b.dataset.dlresume) : undefined;
    const g = storeCache?.catalog.find((x) => x.id === (b.dataset.download ?? b.dataset.dlresume));
    if (!g) return;
    let spec = resume?.spec;
    let version = resume?.version;
    if (!spec) {
      const os = osName as "windows" | "macos" | "linux";
      const v = b.dataset.version ? g.versions?.find((x) => x.id === b.dataset.version) : undefined;
      const file = v ? fileFor(v.files).file : undefined;
      const link = v ? undefined : (fileFor(g.downloads as Partial<Record<"windows" | "macos" | "linux", string>>).file as string | undefined);
      const useOs = !v && link && !g.downloads[os] ? "windows" : os;
      version = v?.version;
      spec = file
        ? { id: g.id, name: g.name, url: file.url, github: null, assets: null, page: null, size: file.size, sha256: file.sha256 || null, start: (file as { start?: string }).start ?? null, first_run: (file as { first_run?: string }).first_run ?? null }
        : { id: g.id, name: g.name, url: link ?? null, github: g.github ?? null, assets: g.assets?.[useOs] ?? null, page: link ?? g.homepage, size: null, sha256: null };
    }
    progress.set(g.id, { ...(resume ?? { got: 0, total: 0 }), state: "resolving", spec, version, speed: 0 });
    paintDownload(g.id);
    void invoke("download_game", { spec }).catch((err) => {
      progress.set(g.id, { state: "error", got: 0, total: 0, error: String(err) });
      toast(String(err), true);
      paintDownload(g.id);
    });
  });
  render();
  void api.rateGames().then((d) => ((data = d), render())).catch(() => {});
  // Friends see you're in the launcher (or what you're playing), every 2 minutes.
  primeSocial(() => tab === "friends" || tab === "groups" || tab === "profile" ? render() : void 0);
  const tell = async () => sendPresence((await api.nowPlaying().catch(() => null))?.name ?? null, data.settings.share_activity !== false);
  window.setTimeout(() => void tell(), 3000);
  clearInterval(presenceTimer);
  presenceTimer = window.setInterval(() => void tell(), 120_000);
  if (data.settings.auto_steam) void importSteam(true);
  void listen("game-exited", async () => {
    refreshSteamAchievements();
    data = await api.library();
    render();
  });
  void listen("game-started", async () => {
    void showPlaying();
    void sendPresence((await api.nowPlaying().catch(() => null))?.name ?? null, data.settings.share_activity !== false);
  });
  // Updates: a check soon after opening, then every 6 hours (Settings can turn this off).
  void listen<{ state: string; got: number; total: number; error?: string | null }>("update-progress", (e) => {
    updateState = e.payload;
    updateBanner();
    if (e.payload.state === "error") toast(e.payload.error ?? "The update didn't work.", true);
  });
  if (data.settings.check_updates !== false) {
    window.setTimeout(() => void checkUpdate(), 4000);
    window.setInterval(() => data.settings.check_updates !== false && void checkUpdate(), 6 * 3600_000);
  }
  document.documentElement.addEventListener("check-updates", async () => {
    const u = await checkUpdate(true);
    if (u && !u.available) toast(`You have the newest version (${u.current}).`);
    if (u?.available) toast(`Version ${u.latest} is out. Use Update now at the bottom right.`);
  });
}

void start();

// The overlay key inside the launcher's own window (some desktops don't pass global keys to the
// app that's in front).
window.addEventListener("keydown", (e) => {
  const want = data.settings.overlay_key;
  if (!want || data.settings.overlay_on === false || e.repeat) return;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(k)) return;
  parts.push(k);
  const norm = (x: string) => x.toLowerCase().replace("commandorcontrol", "ctrl").replace("control", "ctrl").replace(/meta|cmd/, "super");
  if (norm(parts.join("+")) !== norm(want)) return;
  if (keyRecording()) return;
  e.preventDefault();
  void invoke("overlay_toggle");
});

