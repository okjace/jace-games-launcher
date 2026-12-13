import { invoke } from "@tauri-apps/api/core";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { esc, type Data, type Settings } from "./api";

/**
 * The Settings tab. Every switch saves as soon as it changes. The content filter can be
 * locked with a PIN (a speed bump for kids). The overlay key is recorded by pressing it.
 */

type Ctx = {
  data: Data;
  save: () => Promise<void>;
  toast: (t: string, bad?: boolean) => void;
  render: () => void;
  extra: string;
  version: string;
};

/** The same defaults the launcher's Rust side uses, for any setting a library file doesn't have yet. */
const DEFAULTS: Partial<Record<keyof Settings, unknown>> = {
  sort: "name",
  tile_size: "medium",
  show_playtime: true,
  accent: "green",
  text_size: 100,
  start_tab: "library",
  overlay_on: true,
  overlay_opacity: 82,
  overlay_clock: true,
  overlay_always: true,
  share_activity: true,
  chat_sounds: true,
  auto_add: true,
  check_updates: true,
  hide_while_playing: true,
  auto_steam: true,
};
let recording = false;
/** While Settings is waiting for a new overlay key (so pressing it doesn't open the overlay). */
export const keyRecording = () => recording;
let overlayCmd = "";
let defaultDir = "";
let desktop: string | null = null;

const check = (key: keyof Settings, label: string, hint = "") =>
  `<label class="check"><input type="checkbox" data-set="${key}" data-type="bool" /> <span>${esc(label)}${hint ? `<small class="muted block">${esc(hint)}</small>` : ""}</span></label>`;
const pick = (key: keyof Settings, label: string, options: [string, string][]) =>
  `<label>${esc(label)} <select data-set="${key}" data-type="text">${options.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select></label>`;

export function settingsHtml(c: Ctx): string {
  if (!defaultDir) void invoke<string>("default_download_dir").then((d) => ((defaultDir = d), c.render()));
  if (!overlayCmd) void invoke<string>("overlay_command").then((d) => ((overlayCmd = d), c.render()));
  if (desktop === null) void invoke<string>("desktop_name").then((d) => ((desktop = d), c.render())).catch(() => (desktop = ""));
  const s = c.data.settings;
  return `<h1>Settings</h1>
    <div class="settings">
    <section class="panel"><h3>Library</h3>
      ${pick("sort", "Sort games by", [["name", "Name"], ["recent", "Recently played"], ["playtime", "Most played"]])}
      ${pick("tile_size", "Game tile size", [["small", "Small"], ["medium", "Medium"], ["large", "Large"]])}
      ${check("show_playtime", "Show playtime on game pages")}
      ${check("confirm_play", "Ask before starting a game")}
      ${check("auto_steam", "Find new Steam games when the launcher opens")}
      <label>Steam Web API key <small class="muted">(optional)</small><input type="password" data-set="steam_key" autocomplete="off" placeholder="Shows every game you own on Steam" /></label>
      <p class="muted small">Without a key, the library shows the Steam games you've played that aren't installed. With one, it shows every game you own. Make your own free key at <button class="link" data-open="https://steamcommunity.com/dev/apikey">steamcommunity.com/dev/apikey</button> (any domain name works) and paste it here. It stays on this computer and is only sent to Steam.</p>
      ${check("hide_while_playing", "Hide the launcher while a game is running", "It comes back when the game closes.")}
    </section>

    <section class="panel"><h3>Look</h3>
      ${pick("accent", "Accent color", [["green", "Green"], ["blue", "Blue"], ["purple", "Purple"], ["orange", "Orange"], ["pink", "Pink"]])}
      ${pick("text_size", "Text size", [["90", "Small"], ["100", "Normal"], ["115", "Large"], ["130", "Extra large"]])}
      ${check("compact", "Compact layout", "Smaller spacing, more games on screen.")}
      ${check("reduce_motion", "Reduce motion", "Turns off animations.")}
    </section>

    <section class="panel"><h3>Startup and window</h3>
      ${check("start_with_system", "Start when I sign in to my computer", "Opens in the tray, ready to go.")}
      ${check("start_minimized", "Always start in the tray")}
      ${check("close_to_tray", "Closing the window keeps it in the tray", "Quit from the tray icon.")}
      ${pick("start_tab", "Open on", [["library", "Library"], ["store", "Store"], ["friends", "Friends"]])}
    </section>

    <section class="panel"><h3>In-game overlay</h3>
      ${check("overlay_on", "Turn on the overlay")}
      <label>Overlay key <span class="row tight"><kbd class="key">${esc(recording ? "Press the keys…" : s.overlay_key)}</kbd><button class="btn small" id="st-key">${recording ? "Cancel" : "Change key"}</button><button class="btn small" id="st-key-reset">Reset</button></span></label>
      ${check("overlay_always", "The key works even when no game is running", "Off: it only works while a game you started from the launcher is running.")}
      ${s.overlay_always !== false && !/Ctrl|Alt|Super/.test(s.overlay_key) ? `<p class="warn small">While the launcher runs, ${esc(s.overlay_key)} won't work in other apps (it opens the overlay instead). <button class="link" id="st-key-safe">Use Ctrl+Shift+O instead</button></p>` : ""}
      <p class="muted small">Works best with games in windowed or borderless mode.</p>
      <label>Overlay darkness <input type="range" min="50" max="95" step="5" data-set="overlay_opacity" data-type="num" /></label>
      ${check("overlay_clock", "Show the clock in the overlay")}
      <div class="row"><button class="btn small" id="st-ov-test">Open the overlay now</button></div>
      ${desktop?.includes("labwc") ? `<p class="muted small">On your desktop (labwc) the launcher adds this key to labwc's own shortcuts, so it works in every app, even ones that use the same key. (Your original settings are backed up as rc.xml.before-jace-games.)</p><div class="row"><button class="btn small" id="st-ov-desk">Add it again</button></div>` : ""}
      <p class="muted small">If the key does nothing in other apps or games (some Linux desktops, like Wayland ones, don't let apps catch keys), add a keyboard shortcut in your system's settings that runs this command:</p>
      <div class="row tight"><input id="st-ov-cmd" value="${esc(overlayCmd)}" readonly /><button class="btn small" id="st-ov-copy">Copy</button></div>
    </section>

    <section class="panel"><h3>Friends and chat</h3>
      ${check("share_activity", "Let friends see I'm online and what I'm playing")}
      ${check("chat_sounds", "Play a sound for new messages")}
    </section>

    <section class="panel"><h3>Content filter</h3>
      <label>Filter <select id="st-filter">
        <option value="mature" ${s.filter === "mature" || !s.filter ? "selected" : ""}>Hide adult games (default)</option>
        <option value="strict" ${s.filter === "strict" ? "selected" : ""}>Hide adult and violent games</option>
        <option value="off" ${s.filter === "off" ? "selected" : ""}>Show everything</option>
      </select></label>
      <p class="muted small">Applies to your library and the store. Steam games are rated from Steam's age rating and content notes. Hidden games stay installed.</p>
      <label>PIN to change the filter <span class="row tight"><input id="st-pin" type="password" inputmode="numeric" maxlength="8" placeholder="${s.filter_pin ? "PIN is set" : "4 to 8 numbers"}" style="max-width:180px" /><button class="btn small" id="st-pin-set">${s.filter_pin ? "Change PIN" : "Set PIN"}</button>${s.filter_pin ? `<button class="btn small" id="st-pin-clear">Remove PIN</button>` : ""}</span></label>
    </section>

    <section class="panel"><h3>Downloads</h3>
      <label>Save games to <span class="row tight"><input id="st-dir" value="${esc(s.download_dir || defaultDir)}" readonly /><button class="btn small" id="st-dir-pick">Change…</button>${s.download_dir ? `<button class="btn small" id="st-dir-reset">Default</button>` : ""}</span></label>
      ${check("auto_add", "Add downloaded games to my library by themselves")}
    </section>

    <section class="panel"><h3>Updates</h3>
      ${check("check_updates", "Tell me when a new version of the launcher is out")}
      <div class="row"><button class="btn" id="st-check">Check for updates</button><span class="muted small">You have version ${esc(c.version)}.</span></div>
      <p class="muted small">When a new version is out you'll get a notification, and it installs with one click.</p>
    </section>

    ${c.extra}

    <section class="panel"><h3>Data</h3>
      <div class="row"><button class="btn" id="st-data">Open data folder</button><button class="btn danger" id="st-reset">Clear my library</button></div>
      <p class="muted small">Clearing the library only empties this launcher's list. Your games stay installed.</p>
    </section>
    </div>`;
}

/** e.code → the key's name in a shortcut ("KeyO" → "O"). */
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map: Record<string, string> = { Tab: "Tab", Space: "Space", Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete", Pause: "Pause" };
  return map[code] ?? null;
}

export function wireSettings(c: Ctx) {
  const s = c.data.settings;
  const set = async (k: keyof Settings, v: unknown) => {
    (s as Record<string, unknown>)[k] = v;
    await c.save();
    // The launcher holds (or lets go of) the overlay key to match.
    if (k === "overlay_on" || k === "overlay_key" || k === "overlay_always") await invoke("overlay_sync").catch(() => {});
    document.documentElement.dispatchEvent(new CustomEvent("settings-changed"));
  };
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-set]").forEach((el) => {
    const k = el.dataset.set as keyof Settings;
    const v = (s as Record<string, unknown>)[k] ?? DEFAULTS[k];
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = !!v;
    else el.value = String(v ?? "");
    el.addEventListener("change", async () => {
      const type = el.dataset.type;
      const value = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : type === "num" || k === "text_size" ? Number(el.value) : el.value;
      if (k === "start_with_system") {
        try {
          await invoke("set_autostart", { on: value });
        } catch (e) {
          (el as HTMLInputElement).checked = !value;
          return c.toast(String(e), true);
        }
      }
      await set(k, value);
      if (["accent", "text_size", "compact", "reduce_motion", "tile_size", "sort", "overlay_always", "overlay_on"].includes(k)) c.render();
    });
  });

  // The overlay key: press it.
  const keyBtn = document.getElementById("st-key");
  keyBtn?.addEventListener("click", () => {
    recording = !recording;
    c.render();
    if (!recording) return;
    const onKey = async (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") {
        recording = false;
        window.removeEventListener("keydown", onKey, true);
        return c.render();
      }
      const main = keyName(e.code);
      if (!main) return; // only a modifier so far
      const combo = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super", main].filter(Boolean).join("+");
      window.removeEventListener("keydown", onKey, true);
      recording = false;
      const ok = await invoke<boolean>("check_shortcut", { key: combo });
      const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && !/^F\d+$/.test(main);
      if (!ok || plain) {
        c.toast(plain ? "Use a key with Ctrl, Alt or Shift (or an F key), so it doesn't get in the way of typing." : `${combo} can't be used.`, true);
        return c.render();
      }
      await set("overlay_key", combo);
      c.toast(`Overlay key: ${combo}.`);
      c.render();
    };
    window.addEventListener("keydown", onKey, true);
  });
  document.getElementById("st-key-safe")?.addEventListener("click", async () => {
    await set("overlay_key", "Ctrl+Shift+O");
    c.toast("Overlay key: Ctrl+Shift+O.");
    c.render();
  });
  document.getElementById("st-key-reset")?.addEventListener("click", async () => {
    await set("overlay_key", "Shift+Tab");
    c.render();
  });

  // Content filter, behind the PIN when there is one.
  const askPin = () => !s.filter_pin || prompt("Enter the PIN to change the content filter") === s.filter_pin;
  const filter = document.getElementById("st-filter") as HTMLSelectElement | null;
  filter?.addEventListener("change", async () => {
    if (!askPin()) {
      filter.value = s.filter ?? "mature";
      return c.toast("Wrong PIN.", true);
    }
    await set("filter", filter.value);
    c.toast("Content filter saved.");
  });
  document.getElementById("st-pin-set")?.addEventListener("click", async () => {
    const pin = (document.getElementById("st-pin") as HTMLInputElement).value.trim();
    if (!/^\d{4,8}$/.test(pin)) return c.toast("A PIN is 4 to 8 numbers.", true);
    if (!askPin()) return c.toast("Wrong PIN.", true);
    await set("filter_pin", pin);
    c.toast("PIN set. It's needed to change the content filter.");
    c.render();
  });
  document.getElementById("st-pin-clear")?.addEventListener("click", async () => {
    if (!askPin()) return c.toast("Wrong PIN.", true);
    await set("filter_pin", "");
    c.render();
  });

  document.getElementById("st-dir-pick")?.addEventListener("click", async () => {
    const d = await pickFile({ directory: true, title: "Save downloaded games to" }).catch(() => null);
    if (d && !Array.isArray(d)) {
      await set("download_dir", String(d));
      c.render();
    }
  });
  document.getElementById("st-dir-reset")?.addEventListener("click", async () => {
    await set("download_dir", "");
    c.render();
  });
  document.getElementById("st-ov-test")?.addEventListener("click", () => void invoke("overlay_toggle"));
  document.getElementById("st-ov-desk")?.addEventListener("click", async () => {
    try {
      await invoke("setup_desktop_key");
      c.toast(`Done. ${c.data.settings.overlay_key} now opens the overlay in every app. (If you change the key, press this again.)`);
    } catch (e) {
      c.toast(String(e));
    }
  });
  document.getElementById("st-ov-copy")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(overlayCmd);
      c.toast("Copied. Paste it as the command for a new shortcut in your system's keyboard settings.");
    } catch {
      (document.getElementById("st-ov-cmd") as HTMLInputElement | null)?.select();
    }
  });
  document.getElementById("st-check")?.addEventListener("click", (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    b.textContent = "Checking…";
    document.documentElement.dispatchEvent(new CustomEvent("check-updates"));
    setTimeout(() => {
      b.disabled = false;
      b.textContent = "Check for updates";
    }, 2500);
  });
  document.getElementById("st-data")?.addEventListener("click", () => void invoke("open_data_folder").catch((e) => c.toast(String(e), true)));
  document.getElementById("st-reset")?.addEventListener("click", async () => {
    if (!confirm("Clear your library? Your games stay installed; they just leave this launcher's list.")) return;
    c.data.games = [];
    await c.save();
    c.toast("Library cleared.");
    c.render();
  });
}

/** The look settings, on the page (accent color, text size, compact, reduce motion). */
export function applyLook(s: Settings) {
  const colors: Record<string, [string, string]> = { green: ["#3ddc84", "#0c1410"], blue: ["#4ea8ff", "#06121f"], purple: ["#a78bfa", "#130b24"], orange: ["#fb923c", "#1f0e04"], pink: ["#f472b6", "#24070f"] };
  const [accent, on] = colors[s.accent ?? "green"] ?? colors.green;
  const root = document.documentElement;
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--on-accent", on);
  root.style.fontSize = `${Math.min(130, Math.max(90, s.text_size ?? 100)) * 0.14}px`;
  root.classList.toggle("compact", !!s.compact);
  root.classList.toggle("calm", !!s.reduce_motion);
  root.dataset.tiles = s.tile_size ?? "medium";
}
