import { invoke } from "@tauri-apps/api/core";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { esc } from "./api";

/**
 * Your Jace Games profile (game.jace.company/u/<username>): picture, banner, display name,
 * username, pronouns, bio, website, links and color. Saved on game.jace.company with your
 * Jace sign-in (src-tauri/src/games_site.rs), so it's the same everywhere.
 */

const SITE = "https://game.jace.company";
type Profile = { username: string; displayName: string; bio: string; pronouns: string; website: string; links: { label: string; url: string }[]; avatar: string | null; banner: string | null; accent: string; public: boolean; joined: string };

const call = <T>(method: string, path: string, body?: unknown) => invoke<T>("games_call", { method, path, body: body ?? null });
const abs = (u: string | null) => (u && u.startsWith("/") ? `${SITE}${u}` : u);
const COLORS = ["", "#1f9d5a", "#1d8fd0", "#6d4fd6", "#d63384", "#d9580d", "#c8262a", "#b8860b", "#0b8fa8"];

let p: Profile | null = null;
let draft: Profile | null = null;
let note: { ok: boolean; text: string } | null = null;
let busy = "";
let loading = false;

async function load(rerender: () => void) {
  if (loading) return;
  loading = true;
  try {
    p = (await call<{ profile: Profile }>("GET", "/profiles/me")).profile;
    draft = structuredClone(p);
  } catch (e) {
    note = { ok: false, text: String(e) };
  }
  loading = false;
  rerender();
}

export function gamesProfileView(rerender: () => void, stats: { games: number; hours: string }): string {
  if (!p || !draft) {
    void load(rerender);
    return note ? `<p class="error">${esc(note.text)}</p>` : `<p class="muted">Loading your profile…</p>`;
  }
  const d = draft;
  const color = d.accent || "var(--accent)";
  const avatar = abs(d.avatar);
  const banner = abs(d.banner);
  return `<div class="gp">
    <div class="gp-banner" style="${banner ? `background-image:url('${esc(banner)}')` : `background:linear-gradient(135deg, ${color}, #16181d)`}"></div>
    <div class="gp-head">${avatar ? `<img class="gp-av" src="${esc(avatar)}" alt="" />` : `<span class="gp-av" style="background:${color}">${esc(d.displayName[0]?.toUpperCase() ?? "?")}</span>`}
      <div class="gp-names"><h1>${esc(d.displayName || d.username)}</h1><p class="muted">@${esc(d.username)}${d.pronouns ? ` · ${esc(d.pronouns)}` : ""} · ${stats.games} games · ${esc(stats.hours)}</p></div>
      <div class="row tight"><button class="btn small" id="gp-avatar">${busy === "avatar" ? "Uploading…" : "Change picture"}</button><button class="btn small" id="gp-banner">${busy === "banner" ? "Uploading…" : "Change banner"}</button><button class="btn small" data-open="${SITE}/u/${esc(d.username)}">View on the web</button></div></div>
    <div class="panel">
      <div class="two"><label>Display name <input id="gp-name" value="${esc(d.displayName)}" maxlength="32" /></label>
      <label>Username <input id="gp-user" value="${esc(d.username)}" maxlength="20" /></label>
      <label>Pronouns <input id="gp-pron" value="${esc(d.pronouns)}" maxlength="24" placeholder="Optional" /></label>
      <label>Website <input id="gp-web" value="${esc(d.website)}" placeholder="https://…" /></label></div>
      <label>Bio <textarea id="gp-bio" rows="3" maxlength="300">${esc(d.bio)}</textarea></label>
      <p class="muted small">Links</p>
      ${d.links.map((l, i) => `<div class="row tight"><input data-link-label="${i}" value="${esc(l.label)}" placeholder="Label" maxlength="24" style="max-width:160px" /><input data-link-url="${i}" value="${esc(l.url)}" placeholder="https://…" /><button class="btn small" data-link-rm="${i}">✕</button></div>`).join("")}
      ${d.links.length < 5 ? `<button class="btn small" id="gp-link-add">Add a link</button>` : ""}
      <p class="muted small" style="margin-top:14px">Profile color</p>
      <div class="row tight">${COLORS.map((c) => `<button class="swatch ${d.accent === c ? "on" : ""}" data-color="${c}" style="background:${c || "var(--accent)"}" aria-label="${c || "Default"}"></button>`).join("")}</div>
      <label class="check"><input type="checkbox" id="gp-public" ${d.public ? "checked" : ""} /> Public profile (anyone can see it on game.jace.company)</label>
      <div class="row"><button class="btn primary" id="gp-save">${busy === "save" ? "Saving…" : "Save profile"}</button>${note ? `<span class="${note.ok ? "okay" : "error"} small">${esc(note.text)}</span>` : ""}</div>
    </div></div>`;
}

function readForm() {
  if (!draft) return;
  const v = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  draft.displayName = v("gp-name");
  draft.username = v("gp-user").toLowerCase().replace(/[^a-z0-9_.]/g, "");
  draft.pronouns = v("gp-pron");
  draft.website = v("gp-web");
  draft.bio = v("gp-bio");
  draft.public = (document.getElementById("gp-public") as HTMLInputElement | null)?.checked ?? draft.public;
  draft.links = draft.links.map((l, i) => ({
    label: (document.querySelector(`[data-link-label="${i}"]`) as HTMLInputElement | null)?.value ?? l.label,
    url: (document.querySelector(`[data-link-url="${i}"]`) as HTMLInputElement | null)?.value ?? l.url,
  }));
}

async function save(rerender: () => void, extra: Record<string, unknown> = {}) {
  if (!draft) return;
  busy = busy || "save";
  note = null;
  rerender();
  try {
    const d = draft;
    p = (await call<{ profile: Profile }>("PATCH", "/profiles/me", { displayName: d.displayName, username: d.username, pronouns: d.pronouns, website: d.website, bio: d.bio, links: d.links.filter((l) => l.url.trim()), accent: d.accent, public: d.public, ...extra })).profile;
    draft = structuredClone(p);
    note = { ok: true, text: "Saved." };
  } catch (e) {
    note = { ok: false, text: String(e) };
  }
  busy = "";
  rerender();
}

export function wireGamesProfile(rerender: () => void) {
  const on = (id: string, fn: () => void) => document.getElementById(id)?.addEventListener("click", fn);
  on("gp-save", () => (readForm(), void save(rerender)));
  on("gp-link-add", () => {
    readForm();
    draft?.links.push({ label: "", url: "" });
    rerender();
  });
  document.querySelectorAll<HTMLElement>("[data-link-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      readForm();
      draft?.links.splice(Number(b.dataset.linkRm), 1);
      rerender();
    }),
  );
  document.querySelectorAll<HTMLElement>("[data-color]").forEach((b) =>
    b.addEventListener("click", () => {
      readForm();
      if (draft) draft.accent = b.dataset.color ?? "";
      rerender();
    }),
  );
  for (const which of ["avatar", "banner"] as const) {
    on(`gp-${which}`, async () => {
      const file = await pickFile({ multiple: false, title: which === "avatar" ? "Pick a profile picture" : "Pick a banner", filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] }).catch(() => null);
      if (!file || Array.isArray(file)) return;
      readForm();
      busy = which;
      rerender();
      try {
        const path = await invoke<string>("games_upload", { file: String(file) });
        await save(rerender, { [which]: path });
      } catch (e) {
        busy = "";
        note = { ok: false, text: String(e) };
        rerender();
      }
    });
  }
}
