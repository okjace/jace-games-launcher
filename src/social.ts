import { invoke } from "@tauri-apps/api/core";
import { esc } from "./api";

/**
 * Jace Social in the launcher: your profile, friends (with what they're playing),
 * friend requests, direct messages and group chats. Every call goes through the
 * launcher's Rust side (src-tauri/src/social.rs), which keeps the session token.
 */

type Person = { uuid: string; name?: string; display_name?: string; handle?: string; username?: string; avatar_url?: string | null; status?: string; online?: boolean; activity?: { type?: string; details?: string; state?: string } | null; bio?: string };
type Group = { id: string; name?: string | null; members?: Person[]; unread?: number; last_message_at?: string };
type Message = { id: number | string; body: string; created_at: string; sender?: string | Person };

const call = <T = unknown>(method: string, path: string, body?: unknown) => invoke<T>("social_call", { method, path, body: body ?? null });

let connected: boolean | null = null;
let me: Person | null = null;
let friends: { friends: Person[]; incoming: Person[]; outgoing: Person[] } | null = null;
let groups: Group[] | null = null;
/** The open chat: a friend (direct) or a group. */
let chat: { kind: "dm" | "group"; id: string; title: string } | null = null;
let messages: Message[] = [];
/** Who is who in the open group chat (Jace Social sends the people with the messages). */
let people = new Map<string, Person>();
let note = "";
let poll = 0;
let sounds = true;
/** Turns the new-message sound on or off (Settings). */
export function setChatSounds(on: boolean) {
  sounds = on;
}
/** A short, soft two-note sound for a new message. */
function ding() {
  try {
    const ac = new AudioContext();
    [880, 1320].forEach((f, i) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ac.currentTime + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.08, ac.currentTime + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + i * 0.09 + 0.25);
      o.connect(g).connect(ac.destination);
      o.start(ac.currentTime + i * 0.09);
      o.stop(ac.currentTime + i * 0.09 + 0.3);
    });
    setTimeout(() => void ac.close(), 800);
  } catch {}
}

const nameOf = (p?: Person | null) => (p ? p.display_name || p.name || (p.handle ? `@${p.handle}` : "") || p.username || "Someone" : "Someone");
const idOf = (p: Person) => p.uuid;
function avatar(p?: Person | null, size = 32) {
  const url = p?.avatar_url;
  return url
    ? `<img class="av" style="width:${size}px;height:${size}px" src="${esc(url)}" alt="" />`
    : `<span class="av" style="width:${size}px;height:${size}px">${esc(nameOf(p)[0]?.toUpperCase() ?? "?")}</span>`;
}
function doing(p: Person) {
  const a = p.activity;
  if (a?.type === "playing") return `Playing ${esc(a.details || a.state || "a game")}`;
  if (a?.type) return esc(a.details || "Online");
  return p.online || (p.status && p.status !== "offline") ? "Online" : "Offline";
}

async function load(rerender: () => void) {
  try {
    connected = await invoke<boolean>("social_status");
    if (!connected) return rerender();
    [me, friends, groups] = await Promise.all([
      call<Person>("GET", "/me"),
      call<{ friends: Person[]; incoming: Person[]; outgoing: Person[] }>("GET", "/friends"),
      call<{ groups: Group[] }>("GET", "/groups").then((g) => g.groups ?? []),
    ]);
  } catch (e) {
    if (String(e).includes("not_connected")) connected = false;
    else note = String(e);
  }
  rerender();
}

async function loadMessages(rerender: () => void) {
  if (!chat) return;
  const c = chat;
  try {
    const r =
      c.kind === "dm"
        ? await call<{ messages: Message[] }>("GET", `/messages?with=${encodeURIComponent(c.id)}`)
        : await call<{ messages: Message[]; people?: Record<string, Person> | Person[] }>("GET", `/channels/${encodeURIComponent(c.id)}/messages`);
    if (chat !== c) return;
    const ppl = (r as { people?: Record<string, Person> | Person[] }).people ?? {};
    for (const p of Array.isArray(ppl) ? ppl : Object.values(ppl)) people.set(p.uuid, p);
    const fresh = r.messages ?? [];
    const changed = fresh.length !== messages.length || fresh[fresh.length - 1]?.id !== messages[messages.length - 1]?.id;
    const before = messages.length;
    messages = fresh;
    if (changed && before > 0 && sounds && fresh[fresh.length - 1] && (typeof fresh[fresh.length - 1].sender === "string" ? fresh[fresh.length - 1].sender : (fresh[fresh.length - 1].sender as Person | undefined)?.uuid) !== me?.uuid) ding();
    if (changed) rerender();
    if (c.kind === "dm") void call("POST", "/messages/read", { with: c.id }).catch(() => {});
    else void call("POST", `/channels/${encodeURIComponent(c.id)}/read`, {}).catch(() => {});
  } catch (e) {
    note = String(e);
    rerender();
  }
}

/** Stops checking for new messages (leaving the chat, or the tab). */
export function closeChat() {
  clearInterval(poll);
  chat = null;
  messages = [];
  people = new Map();
}

function connectView() {
  return `<div class="empty"><h1>Friends and chat</h1><p class="muted">Connect Jace Social to see your friends and what they're playing, chat, start group chats and set up your profile. It signs in with your Jace account in the browser.</p>
    ${note ? `<p class="error">${esc(note)}</p>` : ""}<div class="row"><button class="btn primary" id="so-connect">Connect Jace Social</button></div></div>`;
}

function chatPane() {
  if (!chat) return `<div class="chat empty-chat muted">Pick a friend or a group chat.</div>`;
  const mine = me?.uuid;
  return `<div class="chat"><div class="chat-head"><b>${esc(chat.title)}</b><button class="btn small" id="ch-close">Close</button></div>
    <div class="msgs" id="msgs">${
      messages.length
        ? messages
            .map((m) => {
              const sid = typeof m.sender === "string" ? m.sender : m.sender?.uuid;
              const who = (typeof m.sender === "object" ? m.sender : null) ?? (sid ? people.get(sid) : undefined) ?? (chat?.kind === "dm" && sid === chat.id ? ({ uuid: sid, name: chat.title } as Person) : undefined);
              const fromMe = sid === mine;
              return `<div class="msg ${fromMe ? "me" : ""}">${fromMe ? "" : avatar(who, 26)}<div><small>${esc(fromMe ? "You" : nameOf(who))} · ${esc(new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</small><p>${esc(m.body)}</p></div></div>`;
            })
            .join("")
        : `<p class="muted">No messages yet. Say hi!</p>`
    }</div>
    <form id="ch-form" class="row tight"><input id="ch-text" placeholder="Message ${esc(chat.title)}" maxlength="2000" autocomplete="off" /><button class="btn primary">Send</button></form></div>`;
}

export function friendsView(rerender: () => void): string {
  if (connected === null) {
    void load(rerender);
    return `<p class="muted">Loading friends…</p>`;
  }
  if (!connected) return connectView();
  const f = friends ?? { friends: [], incoming: [], outgoing: [] };
  const online = [...f.friends].sort((a, b) => Number(doing(b) !== "Offline") - Number(doing(a) !== "Offline") || nameOf(a).localeCompare(nameOf(b)));
  return `<div class="social"><div class="people">
      <h1>Friends</h1>
      <form id="fr-add" class="row tight"><input id="fr-name" placeholder="Add a friend: @handle, Jace or Minecraft name" /><button class="btn small primary">Add</button></form>
      ${note ? `<p class="error small">${esc(note)}</p>` : ""}
      ${f.incoming.length ? `<h3>Friend requests</h3>${f.incoming.map((p) => `<div class="person">${avatar(p)}<span>${esc(nameOf(p))}</span><button class="btn small primary" data-accept="${esc(idOf(p))}">Accept</button><button class="btn small" data-decline="${esc(idOf(p))}">No</button></div>`).join("")}` : ""}
      ${online.length ? online.map((p) => `<button class="person ${chat?.id === idOf(p) ? "on" : ""}" data-dm="${esc(idOf(p))}" data-name="${esc(nameOf(p))}">${avatar(p)}<span><b>${esc(nameOf(p))}</b><small>${doing(p)}</small></span></button>`).join("") : `<p class="muted">No friends yet. Add someone above.</p>`}
      ${f.outgoing.length ? `<h3>Waiting for them</h3>${f.outgoing.map((p) => `<div class="person muted">${avatar(p)}<span>${esc(nameOf(p))}</span><button class="btn small" data-decline="${esc(idOf(p))}">Cancel</button></div>`).join("")}` : ""}
    </div>${chatPane()}</div>`;
}

export function groupsView(rerender: () => void): string {
  if (connected === null) {
    void load(rerender);
    return `<p class="muted">Loading group chats…</p>`;
  }
  if (!connected) return connectView();
  const g = groups ?? [];
  return `<div class="social"><div class="people">
      <h1>Groups</h1>
      <details class="panel"><summary>New group chat</summary>
        <label>Name <input id="gr-name" placeholder="Like: Friday game night" maxlength="60" /></label>
        <p class="muted small">Pick up to 9 friends:</p>
        <div class="picks">${(friends?.friends ?? []).map((p) => `<label class="check"><input type="checkbox" data-pick-friend="${esc(idOf(p))}" /> ${esc(nameOf(p))}</label>`).join("") || `<p class="muted small">Add friends first.</p>`}</div>
        <button class="btn primary" id="gr-make">Start group chat</button>
      </details>
      ${note ? `<p class="error small">${esc(note)}</p>` : ""}
      ${g.length ? g.map((x) => { const title = x.name || (x.members ?? []).filter((m) => m.uuid !== me?.uuid).map(nameOf).join(", ") || "Group chat"; return `<button class="person ${chat?.id === x.id ? "on" : ""}" data-group="${esc(x.id)}" data-name="${esc(title)}"><span class="av">👥</span><span><b>${esc(title)}</b><small>${(x.members ?? []).length} people${x.unread ? ` · ${x.unread} new` : ""}</small></span></button>`; }).join("") : `<p class="muted">No group chats yet.</p>`}
    </div>${chatPane()}</div>`;
}

export function profileView(rerender: () => void, stats: { games: number; hours: string }): string {
  if (connected === null) {
    void load(rerender);
    return `<p class="muted">Loading your profile…</p>`;
  }
  if (!connected) return connectView();
  const p = me ?? ({ uuid: "" } as Person);
  return `<div class="profile"><div class="hero">${avatar(p, 96)}<div class="hero-info"><h1>${esc(nameOf(p))}</h1><p class="muted">${p.handle ? `@${esc(p.handle)}` : ""}</p><p class="muted small">${stats.games} games · ${esc(stats.hours)}</p></div></div>
    <div class="panel"><h3>Edit profile</h3>
      <label>Display name <input id="pr-name" value="${esc(p.display_name ?? "")}" maxlength="32" /></label>
      <label>Bio <textarea id="pr-bio" maxlength="190" rows="3">${esc(p.bio ?? "")}</textarea></label>
      <div class="row"><button class="btn primary" id="pr-save">Save</button></div>
      <p class="muted small">This is your Jace Social profile: friends see it in Jace Social, Jace OneClient and here.</p></div>
    <div class="panel"><h3>Jace Social</h3><button class="btn" id="so-disconnect">Disconnect from this launcher</button></div></div>`;
}

/** Hooks up whatever social view is on screen. */
export function wireSocial(rerender: () => void, toast: (t: string, bad?: boolean) => void) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    note = "";
    try {
      await fn();
      if (done) toast(done);
      await load(rerender);
    } catch (e) {
      note = String(e).replace(/^Error: /, "");
      rerender();
    }
  };
  $("so-connect")?.addEventListener("click", async () => {
    const b = $<HTMLButtonElement>("so-connect")!;
    b.disabled = true;
    b.textContent = "Finish in your browser…";
    note = "";
    try {
      await invoke("social_connect");
      connected = null;
    } catch (e) {
      note = String(e);
    }
    void load(rerender);
  });
  $("so-disconnect")?.addEventListener("click", async () => {
    closeChat();
    await invoke("social_disconnect");
    connected = false;
    me = null;
    rerender();
  });
  $("fr-add")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>("fr-name")!.value.trim();
    if (name) void act(() => call("POST", "/friends", { name }), "Friend request sent.");
  });
  document.querySelectorAll<HTMLElement>("[data-accept]").forEach((b) => b.addEventListener("click", () => void act(() => call("POST", "/friends/respond", { uuid: b.dataset.accept, accept: true }), "You're friends now!")));
  document.querySelectorAll<HTMLElement>("[data-decline]").forEach((b) => b.addEventListener("click", () => void act(() => call("DELETE", `/friends?uuid=${encodeURIComponent(b.dataset.decline!)}`))));
  const open = (kind: "dm" | "group", id: string, title: string) => {
    closeChat();
    chat = { kind, id, title };
    rerender();
    void loadMessages(rerender);
    // New messages every few seconds while the chat is open (nothing runs when it's closed).
    poll = window.setInterval(() => document.visibilityState === "visible" && void loadMessages(rerender), 4000);
  };
  document.querySelectorAll<HTMLElement>("[data-dm]").forEach((b) => b.addEventListener("click", () => open("dm", b.dataset.dm!, b.dataset.name!)));
  document.querySelectorAll<HTMLElement>("[data-group]").forEach((b) => b.addEventListener("click", () => open("group", b.dataset.group!, b.dataset.name!)));
  $("ch-close")?.addEventListener("click", () => (closeChat(), rerender()));
  $("ch-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("ch-text")!;
    const body = input.value.trim();
    if (!body || !chat) return;
    input.value = "";
    try {
      if (chat.kind === "dm") await call("POST", "/messages", { to: chat.id, body });
      else await call("POST", `/channels/${encodeURIComponent(chat.id)}/messages`, { body });
      await loadMessages(rerender);
    } catch (err) {
      toast(String(err), true);
      input.value = body;
    }
  });
  const box = $("msgs");
  if (box) box.scrollTop = box.scrollHeight;
  $("ch-text")?.focus();
  $("gr-make")?.addEventListener("click", () => {
    const members = [...document.querySelectorAll<HTMLInputElement>("[data-pick-friend]:checked")].map((c) => c.dataset.pickFriend!);
    if (!members.length) return toast("Pick at least one friend.", true);
    if (members.length > 9) return toast("Up to 9 friends in a group chat.", true);
    const name = $<HTMLInputElement>("gr-name")!.value.trim() || undefined;
    void act(() => call("POST", "/groups", { name, members }), "Group chat started.");
  });
  $("pr-save")?.addEventListener("click", () =>
    void act(() => call("PATCH", "/me", { display_name: $<HTMLInputElement>("pr-name")!.value.trim(), bio: $<HTMLTextAreaElement>("pr-bio")!.value.trim() }), "Profile saved."),
  );
}

/** Tells friends you're in the launcher, or what you're playing (every 2 minutes while it's open). */
export async function sendPresence(playing: string | null, share = true) {
  if (!connected) return;
  // Not sharing: tell Jace Social nothing about this launcher (null = offline here).
  const activity = !share ? null : playing ? { type: "playing", details: playing, app: "Jace Games Launcher" } : { type: "launcher", app: "Jace Games Launcher" };
  await call("POST", "/presence", { activity }).catch(() => {});
}
export function socialConnected() {
  return connected;
}
export function primeSocial(rerender: () => void) {
  void load(rerender);
}
