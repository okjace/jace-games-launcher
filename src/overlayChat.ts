import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { esc } from "./api";
import { friendName, friendPic, type Friend } from "./widgets";

/**
 * The overlay's chats (a friend, or a group): the whole conversation, checked for new messages
 * every 3 seconds while it's open. Only the message list is redrawn, so what you're typing stays.
 */

type Attachment = { url?: string; name?: string; type?: string; width?: number; height?: number };
type Message = { id: number | string; body: string; created_at: string; sender?: string | Friend; attachments?: Attachment[]; kind?: string };

/** Photos show in the chat; other files are a link that opens in the normal browser. */
function attachmentsHtml(list?: Attachment[]): string {
  return (list ?? [])
    .filter((a) => a.url && /^https:\/\//.test(a.url))
    .map((a) =>
      (a.type ?? "").startsWith("image/")
        ? `<img class="att" src="${esc(a.url!)}" alt="${esc(a.name ?? "Photo")}" loading="lazy" data-open="${esc(a.url!)}" />`
        : `<button class="link att-file" data-open="${esc(a.url!)}">📎 ${esc(a.name ?? "File")}</button>`,
    )
    .join("");
}
export type Group = { id: string; name?: string | null; members?: Friend[]; unread?: number; last_message_at?: string };
export type Chat = { kind: "dm" | "group"; id: string; title: string };

const call = <T = unknown>(method: string, path: string, body?: unknown) => invoke<T>("social_call", { method, path, body: body ?? null });

let me: string | null = null;
let chat: Chat | null = null;
let messages: Message[] = [];
let loaded = false;
let error = "";
const people = new Map<string, Friend>();
let poll = 0;

export const openChatId = () => chat?.id ?? null;

export async function groups(): Promise<Group[] | null> {
  try {
    if (!(await invoke<boolean>("social_status"))) return null;
    const r = await call<{ groups: Group[] }>("GET", "/groups");
    return r.groups ?? [];
  } catch {
    return null;
  }
}

export const groupTitle = (g: Group) => g.name?.trim() || (g.members ?? []).map(friendName).join(", ") || "Group chat";

/** Opens a chat (people: who might be in it, for names and pictures). */
export function openChat(c: Chat, known: Friend[] = []) {
  closeChat();
  chat = c;
  for (const p of known) people.set(p.uuid, p);
  void load(true);
  poll = window.setInterval(async () => {
    if (document.visibilityState === "visible" && (await getCurrentWindow().isVisible().catch(() => false))) void load(false);
  }, 3000);
}

export function closeChat() {
  clearInterval(poll);
  chat = null;
  messages = [];
  loaded = false;
  error = "";
}

const senderId = (m: Message) => (typeof m.sender === "string" ? m.sender : m.sender?.uuid);

function messagesHtml(): string {
  if (error) return `<p class="error">${esc(error)}</p>`;
  if (!loaded) return `<p class="muted">Loading messages…</p>`;
  if (!messages.length) return `<p class="muted">No messages yet. Say hi!</p>`;
  let lastDay = "";
  return messages
    .map((m) => {
      const sid = senderId(m);
      const who = (typeof m.sender === "object" ? m.sender : undefined) ?? (sid ? people.get(sid) : undefined) ?? (chat?.kind === "dm" && sid === chat.id ? ({ uuid: sid, name: chat.title } as Friend) : undefined);
      const mine = !!sid && sid === me;
      const when = new Date(m.created_at);
      const day = when.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
      const sep = day !== lastDay ? `<p class="day">${esc(day)}</p>` : "";
      lastDay = day;
      // Notes from Jace Social itself ("… started the group").
      if (m.kind === "system") return `${sep}<p class="day">${esc(m.body)}</p>`;
      return `${sep}<div class="msg ${mine ? "me" : ""}">${mine || !who ? "" : friendPic(who, 26)}<div><small>${esc(mine ? "You" : who ? friendName(who) : "Someone")} · ${esc(when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</small>${m.body ? `<p>${esc(m.body)}</p>` : ""}${attachmentsHtml(m.attachments)}</div></div>`;
    })
    .join("");
}

/** The chat pane (header, messages, box to type in). */
export function chatHtml(): string {
  if (!chat) return `<section class="panel ov-chat"><p class="muted">Pick someone to see your chat.</p></section>`;
  return `<section class="panel ov-chat"><div class="chat-head"><b>${esc(chat.title)}</b></div>
    <div class="msgs" id="ov-msgs">${messagesHtml()}</div>
    <form id="ov-chat-form" class="row tight"><input id="ov-chat-text" placeholder="Message ${esc(chat.title)}" maxlength="2000" autocomplete="off" /><button class="btn primary">Send</button></form></section>`;
}

/** Puts the newest messages in (keeps your place if you scrolled up). */
function paint(toBottom: boolean) {
  const el = document.getElementById("ov-msgs");
  if (!el) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  el.innerHTML = messagesHtml();
  if (toBottom || nearBottom) el.scrollTop = el.scrollHeight;
}

async function load(first: boolean) {
  if (!chat) return;
  const c = chat;
  try {
    if (!me) me = (await call<Friend>("GET", "/me").catch(() => null))?.uuid ?? null;
    const r =
      c.kind === "dm"
        ? await call<{ messages: Message[] }>("GET", `/messages?with=${encodeURIComponent(c.id)}`)
        : await call<{ messages: Message[]; people?: Record<string, Friend> | Friend[] }>("GET", `/channels/${encodeURIComponent(c.id)}/messages`);
    if (chat !== c) return;
    const ppl = (r as { people?: Record<string, Friend> | Friend[] }).people ?? {};
    for (const p of Array.isArray(ppl) ? ppl : Object.values(ppl)) if (p?.uuid) people.set(p.uuid, p);
    const fresh = r.messages ?? [];
    const changed = !loaded || fresh.length !== messages.length || fresh[fresh.length - 1]?.id !== messages[messages.length - 1]?.id;
    messages = fresh;
    loaded = true;
    error = "";
    if (changed) {
      paint(first);
      if (c.kind === "dm") void call("POST", "/messages/read", { with: c.id }).catch(() => {});
      else void call("POST", `/channels/${encodeURIComponent(c.id)}/read`, {}).catch(() => {});
    }
  } catch (e) {
    if (chat !== c) return;
    error = String(e);
    paint(false);
  }
}

/** After the overlay draws: fill in the messages and hook up sending. */
export function wireChat() {
  if (!chat) return;
  paint(true);
  // Photos and files open in the normal browser (bigger, and files can be saved there).
  document.getElementById("ov-msgs")?.addEventListener("click", (e) => {
    const url = (e.target as HTMLElement).closest<HTMLElement>("[data-open]")?.dataset.open;
    if (url) void invoke("open_link", { url }).catch(() => {});
  });
  const form = document.getElementById("ov-chat-form");
  const input = document.getElementById("ov-chat-text") as HTMLInputElement | null;
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!chat || !input) return;
    const body = input.value.trim();
    if (!body) return;
    input.value = "";
    try {
      if (chat.kind === "dm") await call("POST", "/messages", { to: chat.id, body });
      else await call("POST", `/channels/${encodeURIComponent(chat.id)}/messages`, { body });
      await load(true);
    } catch (err) {
      input.value = body;
      error = String(err);
      paint(false);
    }
  });
}
