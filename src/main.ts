import { listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { api, esc, hours, newGame, steamArt, type Data, type Found, type Game, type JaceUser, type SetupState } from "./api";

const GAMES_SITE = "https://game.jace.company";
const STORE_SITE = "https://jace-store-deb.vercel.app";
const REPO = "okjace/jace-games-launcher";

const root = document.getElementById("app")!;
let data: Data = { games: [], settings: { overlay_key: "Shift+Tab", overlay_on: true, hide_while_playing: true, auto_steam: true, notes: "" } };
let tab: "library" | "store" | "add" | "settings" = "library";
let selected: string | null = null;
let query = "";
let toastTimer = 0;
let me: JaceUser | null = null;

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

const art = (g: Game) => g.image ?? (g.kind === "steam" ? steamArt(g.target) : null);
const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
const badge = (g: Game) => ({ steam: "Steam", web: "Browser", link: "Link", app: g.source === "detected" ? "Found" : "App" })[g.kind];

function tile(g: Game, big = false) {
  const a = art(g);
  return `<div class="art ${big ? "big" : ""}">${a ? `<img src="${esc(a)}" alt="" loading="lazy" onerror="this.remove()" />` : ""}<span>${esc(initials(g.name))}</span></div>`;
}

// ---------- adding games ----------

async function importSteam(quiet = false) {
  const found = await api.steam().catch(() => []);
  const fresh = found.map((s) => newGame({ id: `steam-${s.appid}`, name: s.name, kind: "steam", target: s.appid, source: "steam", cwd: s.folder }));
  const before = data.games.length;
  data = await api.add(fresh);
  const added = data.games.length - before;
  if (!quiet) toast(found.length === 0 ? "No Steam games found on this computer." : added ? `Added ${added} Steam game${added === 1 ? "" : "s"}.` : "Your Steam games are already here.");
  render();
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

function sidebar(): string {
  const shown = data.games
    .filter((g) => !query || g.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));
  return `<aside class="side">
    <input id="search" class="search" placeholder="Search your games" value="${esc(query)}" aria-label="Search your games" />
    <ul class="list">${
      shown.length
        ? shown.map((g) => `<li><button data-pick="${esc(g.id)}" class="${g.id === selected ? "on" : ""}">${g.favorite ? "★ " : ""}${esc(g.name)}</button></li>`).join("")
        : `<li class="muted small pad">${data.games.length ? "No matches." : "No games yet. Add some!"}</li>`
    }</ul>
  </aside>`;
}

function libraryView(): string {
  const g = data.games.find((x) => x.id === selected);
  if (!g) {
    const recent = [...data.games].filter((x) => x.last_played).sort((a, b) => (b.last_played ?? 0) - (a.last_played ?? 0)).slice(0, 8);
    const all = [...data.games].sort((a, b) => a.name.localeCompare(b.name));
    if (!all.length) {
      return `<div class="empty"><h1>Your library is empty</h1><p class="muted">Bring in your Steam games, Minecraft and anything else you play, or grab a free game from the store.</p>
        <div class="row"><button class="btn primary" data-go="add">Add games</button><button class="btn" data-go="store">Browse the store</button></div></div>`;
    }
    const grid = (list: Game[]) => `<div class="grid">${list.map((x) => `<button class="card" data-pick="${esc(x.id)}">${tile(x)}<b>${esc(x.name)}</b><small>${esc(badge(x))}</small></button>`).join("")}</div>`;
    return `${recent.length ? `<h2>Recently played</h2>${grid(recent)}` : ""}<h2>All games <span class="muted small">${all.length}</span></h2>${grid(all)}`;
  }
  const kindText = { steam: "Steam game: starts through Steam", web: "Browser game: plays in a launcher window", link: "Opens with its link", app: "Program on this computer" }[g.kind];
  return `<div class="hero">${tile(g, true)}
    <div class="hero-info">
      <h1>${esc(g.name)}</h1>
      <p class="muted">${esc(kindText)}</p>
      <div class="row">
        <button class="btn primary big" id="play">▶ Play</button>
        <button class="btn" id="fav">${g.favorite ? "★ Favorite" : "☆ Favorite"}</button>
        <button class="btn" id="back">All games</button>
      </div>
      <p class="muted small">${g.kind === "app" ? esc(hours(g.playtime)) : ""}${g.last_played ? `${g.kind === "app" ? " · " : ""}last played ${new Date(g.last_played * 1000).toLocaleDateString()}` : ""}</p>
    </div></div>
    <details class="panel"><summary>Game settings</summary>
      <label>Name <input id="g-name" value="${esc(g.name)}" /></label>
      ${g.kind === "app" ? `<label>Program <input id="g-target" value="${esc(g.target)}" /></label><label>Launch options <input id="g-args" value="${esc(g.args.join(" "))}" placeholder="like -fullscreen" /></label>` : ""}
      ${g.kind === "link" || g.kind === "web" ? `<label>Link <input id="g-target" value="${esc(g.target)}" /></label>` : ""}
      <label>Picture (link) <input id="g-image" value="${esc(g.image ?? "")}" placeholder="https://…" /></label>
      <div class="row"><button class="btn primary" id="g-save">Save</button><button class="btn danger" id="g-remove">Remove from library</button></div>
      <p class="muted small">Removing it only takes it out of this launcher. The game itself stays installed.</p>
    </details>`;
}

let storeCache: { web: Game[]; store: { title: string; summary: string; url: string; icon?: string }[] } | null = null;
async function loadStore() {
  if (storeCache) return storeCache;
  const web: Game[] = [];
  try {
    const r = await fetch(`${GAMES_SITE}/api/launcher/store`);
    const b = await r.json();
    for (const g of b.games ?? []) web.push(newGame({ id: `web-${g.id}`, name: g.name, kind: "web", target: `${GAMES_SITE}/play/${g.id}`, source: "jace", image: g.image ?? null }));
  } catch {}
  const store: { title: string; summary: string; url: string; icon?: string }[] = [];
  try {
    const r = await fetch(`${STORE_SITE}/api/v2/search?limit=40&facets=${encodeURIComponent(JSON.stringify([["project_type:game"]]))}`);
    const b = await r.json();
    for (const h of b.hits ?? []) {
      // Only free games here.
      if (h.price_type && h.price_type !== "free") continue;
      store.push({ title: h.title, summary: h.description ?? "", url: `${STORE_SITE}/project/${h.slug ?? h.project_id}`, icon: h.icon_url ?? undefined });
    }
  } catch {}
  storeCache = { web, store };
  return storeCache;
}

function storeView(): string {
  if (!storeCache) {
    void loadStore().then(render);
    return `<p class="muted">Loading the store…</p>`;
  }
  const have = new Set(data.games.map((g) => g.id));
  return `<h1>Store <span class="pill">Every game is free</span></h1>
    <h2>Play right away</h2>
    <div class="grid">${storeCache.web
      .map((g) => `<div class="card">${tile(g)}<b>${esc(g.name)}</b><div class="row tight"><button class="btn small primary" data-webplay="${esc(g.id)}">Play</button>${have.has(g.id) ? `<span class="muted small">In library</span>` : `<button class="btn small" data-webadd="${esc(g.id)}">Add</button>`}</div></div>`)
      .join("") || `<p class="muted">Couldn't reach Jace Games. Check your internet.</p>`}</div>
    <h2>From Jace Store</h2>
    ${storeCache.store.length
      ? `<div class="grid">${storeCache.store.map((s) => `<div class="card"><div class="art">${s.icon ? `<img src="${esc(s.icon)}" alt="" />` : ""}<span>${esc(initials(s.title))}</span></div><b>${esc(s.title)}</b><small>${esc(s.summary.slice(0, 80))}</small><button class="btn small" data-open="${esc(s.url)}">Get (free)</button></div>`).join("")}</div>`
      : `<p class="muted">No games on Jace Store yet. Made a game? <button class="link" data-open="${STORE_SITE}">Add it to Jace Store</button>, free for everyone.</p>`}`;
}

let foundCache: Found[] | null = null;
function addView(): string {
  if (!foundCache) void api.detect().then((f) => ((foundCache = f), render())).catch(() => ((foundCache = []), render()));
  const have = new Set(data.games.map((g) => `${g.target}|${g.args.join(" ")}`));
  return `<h1>Add games</h1>
    <div class="cards3">
      <div class="panel"><h3>Steam</h3><p class="muted">Bring in every game you've installed with Steam. They start through Steam, like normal.</p><button class="btn primary" id="steam">Import Steam games</button></div>
      <div class="panel"><h3>Any game or app</h3><p class="muted">Pick a program: a game, an emulator, another launcher, anything.</p><button class="btn primary" id="program">Choose a program…</button></div>
      <div class="panel"><h3>A link</h3><p class="muted">A website game, or another launcher's link (like steam:// or minecraft:).</p><div class="row tight"><input id="link-name" placeholder="Name" /><input id="link-url" placeholder="https://… or app://…" /></div><button class="btn" id="link">Add link</button></div>
    </div>
    <h2>Found on this computer</h2>
    ${foundCache === null ? `<p class="muted">Looking…</p>` : foundCache.length ? `<ul class="found">${foundCache.map((f, i) => `<li><span>${esc(f.name)}</span>${have.has(`${f.target}|${f.args.join(" ")}`) ? `<span class="muted small">In library</span>` : `<button class="btn small" data-found="${i}">Add</button>`}</li>`).join("")}</ul>` : `<p class="muted">Nothing else found. Minecraft, Jace Launcher, Prism, Epic and others show up here when they're installed.</p>`}`;
}

function settingsView(): string {
  const s = data.settings;
  return `<h1>Settings</h1>
    <div class="panel">
      <label class="check"><input type="checkbox" id="s-overlay" ${s.overlay_on ? "checked" : ""} /> In-game overlay</label>
      <label>Overlay key <input id="s-key" value="${esc(s.overlay_key)}" /></label>
      <p class="muted small">The key only belongs to the launcher while a game it started is running. Works best with games in windowed or borderless mode.</p>
      <label class="check"><input type="checkbox" id="s-hide" ${s.hide_while_playing ? "checked" : ""} /> Hide the launcher while playing</label>
      <label class="check"><input type="checkbox" id="s-steam" ${s.auto_steam ? "checked" : ""} /> Find new Steam games when the launcher opens</label>
      <button class="btn primary" id="s-save">Save</button>
    </div>
    <div class="panel"><h3>Jace account</h3><p class="muted">Signed in as <b>${esc(me?.username ?? "")}</b>. You need a Jace account to use the launcher and its store.</p><button class="btn" id="sign-out">Sign out</button></div>
    <div class="panel"><h3>About</h3><p class="muted" id="about">Jace Games Launcher</p>
      <div class="row"><button class="btn" data-open="https://github.com/${REPO}">Source on GitHub</button><button class="btn" data-open="${GAMES_SITE}">game.jace.company</button></div></div>`;
}

function render() {
  const tabs: [typeof tab, string][] = [["library", "Library"], ["store", "Store"], ["add", "Add games"], ["settings", "Settings"]];
  root.innerHTML = `<header class="top"><div class="brand"><span class="logo">J</span> Jace <b>Games</b></div>
      <nav>${tabs.map(([t, l]) => `<button data-tab="${t}" class="${tab === t ? "on" : ""}">${l}</button>`).join("")}</nav>
      <div id="playing" class="playing"></div>${me ? `<div class="me" title="Signed in with Jace">${me.picture ? `<img src="${esc(me.picture)}" alt="" />` : `<span class="logo">${esc(me.username[0]?.toUpperCase() ?? "J")}</span>`}${esc(me.username)}</div>` : ""}</header>
    <div class="body">${tab === "library" ? sidebar() : ""}<main class="main">${tab === "library" ? libraryView() : tab === "store" ? storeView() : tab === "add" ? addView() : settingsView()}</main></div>
    <div id="update"></div>`;
  wire();
  void showPlaying();
}

async function showPlaying() {
  const p = await api.nowPlaying().catch(() => null);
  const el = document.getElementById("playing");
  if (el) el.innerHTML = p ? `Playing <b>${esc(p.name)}</b> · <button class="link" id="ov">Overlay</button>` : "";
  document.getElementById("ov")?.addEventListener("click", () => void api.overlay());
}

function wire() {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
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
  $("play")?.addEventListener("click", () => g && void play(g));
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
    g.image = $<HTMLInputElement>("g-image")!.value.trim() || null;
    await save();
    toast("Saved.");
    render();
  });
  $("g-remove")?.addEventListener("click", async () => {
    if (!g || !confirm(`Remove ${g.name} from the launcher? The game stays installed.`)) return;
    data.games = data.games.filter((x) => x.id !== g.id);
    selected = null;
    await save();
    render();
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
  root.querySelectorAll<HTMLElement>("[data-webplay]").forEach((b) =>
    b.addEventListener("click", () => {
      const w = storeCache?.web.find((x) => x.id === b.dataset.webplay);
      if (w) void play(w);
    }),
  );
  root.querySelectorAll<HTMLElement>("[data-webadd]").forEach((b) =>
    b.addEventListener("click", async () => {
      const w = storeCache?.web.find((x) => x.id === b.dataset.webadd);
      if (!w) return;
      data = await api.add([w]);
      toast(`Added ${w.name} to your library.`);
      render();
    }),
  );
  $("s-save")?.addEventListener("click", async () => {
    data.settings.overlay_on = $<HTMLInputElement>("s-overlay")!.checked;
    data.settings.overlay_key = $<HTMLInputElement>("s-key")!.value.trim() || "Shift+Tab";
    data.settings.hide_while_playing = $<HTMLInputElement>("s-hide")!.checked;
    data.settings.auto_steam = $<HTMLInputElement>("s-steam")!.checked;
    await save();
    toast("Settings saved.");
  });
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

async function checkUpdate() {
  try {
    const [info, r] = await Promise.all([api.info(), fetch(`https://api.github.com/repos/${REPO}/releases/latest`)]);
    if (!r.ok) return;
    const rel = await r.json();
    const latest = String(rel.tag_name ?? "").replace(/^v/, "");
    const newer = (a: string, b: string) => {
      const x = a.split(".").map(Number), y = b.split(".").map(Number);
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
      return false;
    };
    if (latest && newer(latest, info.version)) {
      const el = document.getElementById("update");
      if (el) el.innerHTML = `<div class="update">Jace Games Launcher ${esc(latest)} is out. <button class="link" id="get-update">Download</button></div>`;
      document.getElementById("get-update")?.addEventListener("click", () => void api.open(`${GAMES_SITE}/#download`));
    }
  } catch {}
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

async function openLibrary() {
  data = await api.library();
  render();
  if (data.settings.auto_steam) void importSteam(true);
  void listen("game-exited", async () => {
    data = await api.library();
    render();
  });
  void listen("game-started", () => void showPlaying());
  window.setTimeout(() => void checkUpdate(), 4000);
}

void start();
