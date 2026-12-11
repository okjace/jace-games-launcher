// Browser preview only (npm run dev outside the app): pretends to be the launcher's Rust side
// with sample games, so the window can be looked at in a normal browser. Never used in the app.
const w = window as unknown as Record<string, unknown>;
if (import.meta.env.DEV && !w.__TAURI_INTERNALS__) {
  const now = Math.floor(Date.now() / 1000);
  const data = {
    games: [
      { id: "steam-620", name: "Portal 2", kind: "steam", target: "620", args: [], source: "steam", favorite: true, playtime: 0, last_played: now - 3600, added: now },
      { id: "steam-413150", name: "Stardew Valley", kind: "steam", target: "413150", args: [], source: "steam", favorite: false, playtime: 0, added: now },
      { id: "found-jace-launcher", name: "Jace Launcher (Minecraft)", kind: "app", target: "/home/you/Applications/JaceLauncher.AppImage", args: [], source: "detected", favorite: false, playtime: 5400, last_played: now - 86400, added: now },
      { id: "web-tetris", name: "Tetris", kind: "web", target: "https://game.jace.company/play/tetris", args: [], source: "jace", favorite: false, playtime: 0, added: now },
    ],
    settings: { overlay_key: "Shift+Tab", overlay_on: true, hide_while_playing: true, auto_steam: false, notes: "" },
  };
  const setup = new URLSearchParams(location.search).has("setup");
  const replies: Record<string, (a: Record<string, unknown>) => unknown> = {
    library_get: () => data,
    library_save: () => null,
    library_add: () => data,
    steam_scan: () => [],
    detect_scan: () => [{ name: "Minecraft Launcher", kind: "app", target: "/usr/bin/minecraft-launcher", args: [] }, { name: "Prism Launcher (Minecraft)", kind: "app", target: "/usr/bin/prismlauncher", args: [] }],
    now_playing: () => null,
    setup_state: () => ({ needed: setup, upgrade: false, uninstall: false, default_dir: "C:\\Users\\you\\AppData\\Local\\Programs\\Jace Games Launcher", os: "windows", version: "0.1.0", options: [["menu", "Add to the Start menu", true], ["desktop", "Create a desktop shortcut", true]] }),
    app_info: () => ({ version: "0.1.0", os: "preview" }),
    auth_state: () => (new URLSearchParams(location.search).has("signedout") ? { user: null } : { user: { id: "u1", username: "okjace", picture: null } }),
    auth_sign_in: () => ({ id: "u1", username: "okjace", picture: null }),
    rate_games: () => data,
    default_download_dir: () => "/home/you/Downloads/Jace Games",
    check_shortcut: () => true,
    games_call: (a) => (String(a.path) === "/profiles/me" ? { profile: { username: "okjace", displayName: "okjace", bio: "Making games.", pronouns: "", website: "https://jace.company/", links: [{ label: "GitHub", url: "https://github.com/okjace" }], avatar: null, banner: null, accent: "#6d4fd6", public: true, joined: new Date().toISOString() } } : { ok: true }),
    oneclient_status: () => ({ installed: false, path: null, linked: null, download: "https://github.com/okjace" }),
    social_status: () => !new URLSearchParams(location.search).has("nosocial"),
    social_call: (a) => {
      const path = String(a.path);
      const p = (uuid: string, name: string, extra = {}) => ({ uuid, name, handle: name.toLowerCase(), avatar_url: null, online: true, status: "online", activity: null, ...extra });
      if (path === "/me") return { ...p("me", "okjace"), display_name: "okjace", bio: "Making games." };
      if (path === "/friends") return { friends: [p("f1", "Sam", { activity: { type: "playing", details: "Portal 2" } }), p("f2", "Riley"), p("f3", "Alex", { online: false, status: "offline" })], incoming: [p("f4", "Jordan")], outgoing: [] };
      if (path === "/groups") return { groups: [{ id: "g1", name: "Friday game night", members: [p("me", "okjace"), p("f1", "Sam"), p("f2", "Riley")], unread: 2 }] };
      if (path.startsWith("/messages?") || path.includes("/messages")) return { messages: [{ id: 1, sender: "f1", body: "want to play later?", created_at: new Date(Date.now() - 600000).toISOString() }, { id: 2, sender: "me", body: "yes! after dinner", created_at: new Date().toISOString() }], people: { f1: p("f1", "Sam"), me: p("me", "okjace") } };
      return { ok: true };
    },
  };
  w.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: Record<string, unknown>) => (replies[cmd] ? replies[cmd](args) : cmd.startsWith("plugin:") ? 0 : null),
    transformCallback: () => 0,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  };
}
export {};
