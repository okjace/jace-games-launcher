import { invoke } from "@tauri-apps/api/core";
import { esc } from "./api";

/**
 * A store game's own page in the launcher: trailer, screenshots, the download button (and older
 * versions), details, system requirements, what's new, and reviews (with your computer and play time filled in).
 */

type Os = "windows" | "macos" | "linux";
export type VersionFile = { key: string; url: string; name: string; size: number; sha256: string };
export type StoreVersion = { id: string; version: string; changelog: string; files: Partial<Record<Os, VersionFile>>; size: number; date: string };
export type CatalogGame = {
  id: string; name: string; description: string; rating: string; genre: string; image?: string | null; homepage: string;
  downloads: Partial<Record<Os, string>>; github?: string; assets?: Partial<Record<Os, string[]>>;
  // Published on Gameworks:
  published?: boolean; tagline?: string; long_description?: string; tags?: string[]; languages?: string[];
  video?: { kind: "upload"; url: string } | { kind: "youtube"; id: string } | null; screenshots?: string[];
  features?: Record<string, boolean>; requirements?: Partial<Record<Os, Record<string, string>>>; released_at?: string | null; updated_at?: string;
  download_count?: number; reasons?: string[]; studio?: { name: string; slug: string; logo: string | null } | null; by?: string;
  versions?: StoreVersion[]; latest?: StoreVersion | null; web_url?: string | null;
};
type Review = {
  id: string; username: string; picture: string | null; stars: number; body: string; recommended: boolean; specs: Record<string, string>;
  playtime_minutes: number; version: string; source: string; helpful: number; voted: boolean; reply: string; created_at: string;
};
type Reviews = { count: number; average: number; counts: number[]; recommended: number; reviews: Review[]; mine: Review | null };

const OS_NAME: Record<string, string> = { windows: "Windows", macos: "Mac", linux: "Linux" };
const FEATURES: Record<string, string> = { single: "Single player", multi_local: "Local multiplayer", multi_online: "Online multiplayer", coop: "Co-op", controller: "Controller support", cloud_saves: "Cloud saves", achievements: "Achievements", offline: "Plays offline" };
const size = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
const day = (d?: string | null) => (d ? new Date(d).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "");
const stars = (n: number) => `<span class="stars">${"★".repeat(Math.round(n))}<i>${"★".repeat(5 - Math.round(n))}</i></span>`;
const hrs = (m: number) => (m < 60 ? `${m} min` : `${(m / 60).toFixed(m < 600 ? 1 : 0)} hours`);
const call = <T>(method: string, path: string, body?: unknown) => invoke<T>("games_call", { method, path, body: body ?? null });

let reviews: Reviews | null = null;
let reviewsFor = "";
let writing = false;
let reviewsFailed = false;
let sort = "helpful";
let big: string | null = null;

export type PageCtx = {
  os: Os;
  downloadButton: (g: CatalogGame, version?: StoreVersion) => string;
  ratingLabel: (r: string) => string;
  playtimeSeconds: number;
  render: () => void;
  toast: (msg: string, bad?: boolean) => void;
};

async function loadReviews(id: string, render: () => void) {
  reviewsFor = id;
  reviews = await call<Reviews>("GET", `/store/reviews/${encodeURIComponent(id)}?sort=${sort}`).catch(() => null);
  reviewsFailed = !reviews;
  render();
}

export function gamePage(g: CatalogGame, ctx: PageCtx): string {
  if (reviewsFor !== g.id) {
    reviews = null;
    reviewsFailed = false;
    writing = false;
    void loadReviews(g.id, ctx.render);
  }
  const latest = g.latest ?? null;
  const older = (g.versions ?? []).slice(1);
  const v = g.video;
  const media = v?.kind === "upload"
    ? `<video class="gp-video" src="${esc(v.url)}" controls playsinline ${g.image ? `poster="${esc(g.image)}"` : ""}></video>`
    : v?.kind === "youtube"
      ? `<button class="gp-yt" data-open="https://www.youtube.com/watch?v=${esc(v.id)}"><img src="https://i.ytimg.com/vi/${esc(v.id)}/hqdefault.jpg" alt="" /><span>▶ Watch the trailer</span></button>`
      : g.image ? `<img class="gp-video" src="${esc(g.image)}" alt="" />` : "";
  const shots = (g.screenshots ?? []).map((u) => `<button class="gp-shot" data-shot="${esc(u)}"><img src="${esc(u)}" alt="Screenshot" loading="lazy" /></button>`).join("");
  const req = Object.entries(g.requirements ?? {});
  const feats = Object.entries(g.features ?? {}).filter(([, on]) => on).map(([k]) => `<span class="pill">${esc(FEATURES[k] ?? k)}</span>`).join("");
  const by = g.studio ? g.studio.name : g.by;
  const other = latest ? (Object.keys(latest.files) as Os[]).filter((o) => o !== ctx.os) : [];
  return `<div class="gp">
    <button class="btn small" data-store-back>← Store</button>
    <div class="gp-main">
      <div class="gp-left">
        <h1>${esc(g.name)}</h1>
        ${g.tagline ? `<p class="muted gp-tag">${esc(g.tagline)}</p>` : ""}
        ${by ? `<p class="small">by <b>${esc(by)}</b></p>` : ""}
        ${media}
        ${shots ? `<div class="gp-shots">${shots}</div>` : ""}
        <p class="gp-about">${esc(g.long_description || g.description)}</p>
        ${req.length ? `<h2>System requirements</h2><div class="gp-req">${req.map(([os, r]) => `<div class="panel"><b>${OS_NAME[os]}</b>${Object.entries(r ?? {}).map(([k, x]) => `<small>${esc({ os: "System", cpu: "Processor", memory: "Memory", gpu: "Graphics", storage: "Space" }[k] ?? k)}: ${esc(x)}</small>`).join("")}</div>`).join("")}</div>` : ""}
        ${latest ? `<h2>What's new in ${esc(latest.version)}</h2><p class="gp-about small">${esc(latest.changelog || "No notes for this version.")}</p>` : ""}
        ${older.length ? `<details class="gp-older"><summary>Older versions (${older.length})</summary>${older.map((o) => `<div class="panel"><b>${esc(o.version)}</b> <small class="muted">${day(o.date)} · ${size(o.size)}</small>${o.changelog ? `<p class="small muted">${esc(o.changelog)}</p>` : ""}<div class="row tight">${o.files[ctx.os] ? ctx.downloadButton(g, o) : `<small class="muted">Not for this computer</small>`}</div></div>`).join("")}</details>` : ""}
        ${reviewsHtml(ctx)}
      </div>
      <aside class="gp-side">
        ${g.image ? `<img class="gp-cover" src="${esc(g.image)}" alt="" />` : ""}
        <div class="panel gp-buy">
          <b class="gp-free">Free</b>
          ${ctx.downloadButton(g, latest ?? undefined)}
          ${latest?.files[ctx.os] ? `<small class="muted">${OS_NAME[ctx.os]} · ${size(latest.files[ctx.os]!.size)} · version ${esc(latest.version)}</small>` : ""}
          ${other.length ? `<small class="muted">Also for ${other.map((o) => OS_NAME[o]).join(" and ")}</small>` : ""}
          ${g.web_url ? `<button class="btn" data-open="${esc(g.web_url)}">Play in the browser</button>` : ""}
          <button class="btn small" data-open="https://game.jace.company/store/${esc(g.id)}">Open on the web</button>
        </div>
        <dl class="gp-facts">
          <dt>Genre</dt><dd>${esc(g.genre)}</dd>
          <dt>Rating</dt><dd>${esc(ctx.ratingLabel(g.rating))}${g.reasons?.length ? `<small class="muted"> (${esc(g.reasons.join(", ").toLowerCase())})</small>` : ""}</dd>
          ${g.released_at ? `<dt>Released</dt><dd>${day(g.released_at)}</dd>` : ""}
          ${g.published && g.updated_at ? `<dt>Updated</dt><dd>${day(g.updated_at)}</dd>` : ""}
          ${g.published ? `<dt>Downloads</dt><dd>${(g.download_count ?? 0).toLocaleString()}</dd>` : ""}
          ${g.languages?.length ? `<dt>Languages</dt><dd>${esc(g.languages.join(", "))}</dd>` : ""}
        </dl>
        ${feats ? `<div class="row tight wrap">${feats}</div>` : ""}
        ${g.tags?.length ? `<small class="muted">Tags: ${esc(g.tags.join(", "))}</small>` : ""}
        ${g.homepage ? `<button class="btn small" data-open="${esc(g.homepage)}">Website</button>` : ""}
      </aside>
    </div>
    ${big ? `<button class="gp-big" data-shot-close><img src="${esc(big)}" alt="" /></button>` : ""}
  </div>`;
}

function reviewsHtml(ctx: PageCtx): string {
  const r = reviews;
  if (!r) return `<h2>Reviews</h2><p class="muted small">${reviewsFailed ? "Couldn't load reviews right now." : "Loading reviews…"}</p>`;
  const m = r.mine;
  const form = writing
    ? `<form class="panel gp-form" id="review-form">
        <div class="gp-pick">${[1, 2, 3, 4, 5].map((s) => `<button type="button" data-star="${s}" class="${s <= (m?.stars ?? 5) ? "on" : ""}">★</button>`).join("")}</div>
        <input type="hidden" id="rv-stars" value="${m?.stars ?? 5}" />
        <div class="row tight"><label><input type="radio" name="rv-rec" value="1" ${m?.recommended === false ? "" : "checked"} /> 👍 I recommend it</label><label><input type="radio" name="rv-rec" value="0" ${m?.recommended === false ? "checked" : ""} /> 👎 I don't</label></div>
        <textarea id="rv-body" rows="4" maxlength="3000" placeholder="What did you like or not like?">${esc(m?.body ?? "")}</textarea>
        <small class="muted">Your play time (${hrs(Math.round(ctx.playtimeSeconds / 60))}) and this computer's system, processor and memory are added for you.</small>
        <div class="row tight"><button class="btn primary">Post review</button><button type="button" class="btn" data-review-cancel>Cancel</button>${m ? `<button type="button" class="btn danger" data-review-delete="${esc(m.id)}">Delete</button>` : ""}</div>
      </form>`
    : `<button class="btn primary" data-review-write>${m ? "Edit your review" : "Write a review"}</button>`;
  return `<h2>Reviews</h2>
    <div class="panel gp-score"><div><b class="gp-avg">${r.count ? r.average.toFixed(1) : "–"}</b>${stars(r.average)}<small class="muted">${r.count} review${r.count === 1 ? "" : "s"}</small></div>
      <div class="gp-bars">${[5, 4, 3, 2, 1].map((s) => `<div><span>${s}</span><i><b style="width:${r.count ? (r.counts[s - 1] / r.count) * 100 : 0}%"></b></i><span>${r.counts[s - 1]}</span></div>`).join("")}</div>
      ${r.count ? `<small>👍 ${Math.round((r.recommended / r.count) * 100)}% recommend it</small>` : ""}</div>
    ${form}
    ${r.count > 1 ? `<select id="rv-sort"><option value="helpful" ${sort === "helpful" ? "selected" : ""}>Most helpful</option><option value="new" ${sort === "new" ? "selected" : ""}>Newest</option><option value="high" ${sort === "high" ? "selected" : ""}>Highest rated</option><option value="low" ${sort === "low" ? "selected" : ""}>Lowest rated</option></select>` : ""}
    ${r.reviews
      .map(
        (x) => `<div class="panel gp-review"><div class="row tight">${x.picture ? `<img class="av" src="${esc(x.picture)}" alt="" />` : `<span class="av">${esc(x.username[0] ?? "?")}</span>`}<b>${esc(x.username)}</b>${stars(x.stars)}<small>${x.recommended ? "👍 Recommends" : "👎 Doesn't recommend"}</small><small class="muted">${day(x.created_at)}</small></div>
        <small class="muted">${x.playtime_minutes ? `🕒 ${hrs(x.playtime_minutes)} played${x.source === "launcher" ? " (tracked)" : ""} · ` : ""}${x.version ? `Version ${esc(x.version)} · ` : ""}${esc(Object.values(x.specs).filter(Boolean).join(" · "))}</small>
        ${x.body ? `<p>${esc(x.body)}</p>` : ""}
        ${x.reply ? `<div class="gp-reply"><b>Developer reply</b><p>${esc(x.reply)}</p></div>` : ""}
        <button class="btn small ${x.voted ? "primary" : ""}" data-helpful="${esc(x.id)}">👍 Helpful (${x.helpful})</button></div>`,
      )
      .join("")}`;
}

export function wireGamePage(root: HTMLElement, g: CatalogGame, ctx: PageCtx & { back: () => void }) {
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
  q("[data-store-back]")?.addEventListener("click", () => ((big = null), (reviewsFor = ""), ctx.back()));
  root.querySelectorAll<HTMLElement>("[data-shot]").forEach((b) => b.addEventListener("click", () => ((big = b.dataset.shot!), ctx.render())));
  q("[data-shot-close]")?.addEventListener("click", () => ((big = null), ctx.render()));
  q("[data-review-write]")?.addEventListener("click", () => ((writing = true), ctx.render()));
  q("[data-review-cancel]")?.addEventListener("click", () => ((writing = false), ctx.render()));
  q<HTMLSelectElement>("#rv-sort")?.addEventListener("change", (e) => ((sort = (e.target as HTMLSelectElement).value), void loadReviews(g.id, ctx.render)));
  root.querySelectorAll<HTMLElement>("[data-star]").forEach((b) =>
    b.addEventListener("click", () => {
      const n = Number(b.dataset.star);
      (q<HTMLInputElement>("#rv-stars")!).value = String(n);
      root.querySelectorAll<HTMLElement>("[data-star]").forEach((x) => x.classList.toggle("on", Number(x.dataset.star) <= n));
    }),
  );
  const act = async (f: () => Promise<unknown>, done?: string) => {
    try {
      await f();
      if (done) ctx.toast(done);
      await loadReviews(g.id, ctx.render);
    } catch (e) {
      ctx.toast(String(e), true);
    }
  };
  q("[data-review-delete]")?.addEventListener("click", (e) => act(() => call("DELETE", `/store/reviews/r/${(e.currentTarget as HTMLElement).dataset.reviewDelete}`).then(() => (writing = false)), "Review deleted."));
  root.querySelectorAll<HTMLElement>("[data-helpful]").forEach((b) => b.addEventListener("click", () => act(() => call("POST", `/store/reviews/r/${b.dataset.helpful}/helpful`, {}))));
  q("#review-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const specs = await invoke<Record<string, string>>("pc_specs").catch(() => ({}));
    const body = {
      stars: Number(q<HTMLInputElement>("#rv-stars")!.value),
      recommended: q<HTMLInputElement>('input[name="rv-rec"]:checked')?.value !== "0",
      body: q<HTMLTextAreaElement>("#rv-body")!.value,
      playtime_minutes: Math.round(ctx.playtimeSeconds / 60),
      version: g.latest?.version ?? "",
      specs,
    };
    await act(() => call("POST", `/store/reviews/${encodeURIComponent(g.id)}`, body).then(() => (writing = false)), "Thanks for your review!");
  });
}
