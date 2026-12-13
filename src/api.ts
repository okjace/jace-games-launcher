import { invoke } from "@tauri-apps/api/core";

export type Kind = "app" | "steam" | "web" | "link";
export type Game = {
  id: string;
  name: string;
  kind: Kind;
  target: string;
  args: string[];
  cwd?: string | null;
  image?: string | null;
  source: string;
  favorite: boolean;
  playtime: number;
  last_played?: number | null;
  added: number;
  rating?: string | null;
  first_run?: string | null;
  /** Linux, Windows programs: the Proton folder to use, "off", or null for the newest. */
  proton?: string | null;
};
export type Settings = {
  overlay_key: string;
  overlay_on: boolean;
  hide_while_playing: boolean;
  auto_steam: boolean;
  /** Optional Steam Web API key: lists every game you own on Steam. */
  steam_key?: string;
  notes: string;
  filter?: string;
  filter_pin?: string;
  start_with_system?: boolean;
  start_minimized?: boolean;
  close_to_tray?: boolean;
  start_tab?: string;
  sort?: string;
  tile_size?: string;
  show_playtime?: boolean;
  confirm_play?: boolean;
  accent?: string;
  compact?: boolean;
  reduce_motion?: boolean;
  text_size?: number;
  overlay_opacity?: number;
  overlay_clock?: boolean;
  overlay_always?: boolean;
  overlay_tabs?: string[];
  overlay_tabs_version?: number;
  overlay_pins?: string[];
  overlay_home?: string;
  overlay_adblock?: boolean;
  share_activity?: boolean;
  chat_sounds?: boolean;
  download_dir?: string;
  auto_add?: boolean;
  check_updates?: boolean;
};
export type Data = { games: Game[]; settings: Settings };
export type SteamGame = { appid: string; name: string; folder: string };
export type Found = { name: string; kind: "app" | "link"; target: string; args: string[] };
export type SetupState = { needed: boolean; upgrade: boolean; uninstall: boolean; default_dir: string; os: string; version: string; options: [string, string, boolean][] };
export type NowPlaying = { id: string; name: string; started: number };
export type JaceUser = { id: string; username: string; picture?: string | null };
export type AuthState = { user: JaceUser | null; offline?: boolean; banned?: boolean };
/** Jace OneClient, the Minecraft launcher: a separate program this launcher starts. */
export type OneClientStatus = { installed: boolean; path: string | null; linked: { username: string; uuid: string } | null; download: string };

export const api = {
  library: () => invoke<Data>("library_get"),
  save: (data: Data) => invoke<void>("library_save", { data }),
  add: (games: Game[]) => invoke<Data>("library_add", { games }),
  steam: () => invoke<SteamGame[]>("steam_scan"),
  rateGames: () => invoke<Data>("rate_games"),
  detect: () => invoke<Found[]>("detect_scan"),
  play: (id: string) => invoke<void>("play", { id }),
  open: (url: string) => invoke<void>("open_link", { url }),
  nowPlaying: () => invoke<NowPlaying | null>("now_playing"),
  overlay: () => invoke<void>("overlay_toggle"),
  setup: () => invoke<SetupState>("setup_state"),
  install: (dir: string, menu: boolean, desktop: boolean) => invoke<void>("setup_install", { dir, menu, desktop }),
  uninstall: (removeLibrary: boolean) => invoke<void>("setup_uninstall", { removeLibrary }),
  info: () => invoke<{ version: string; os: string }>("app_info"),
  auth: () => invoke<AuthState>("auth_state"),
  signIn: () => invoke<JaceUser>("auth_sign_in"),
  signOut: () => invoke<void>("auth_sign_out"),
  oneclient: () => invoke<OneClientStatus>("oneclient_status"),
  openOneClient: (signIn: boolean) => invoke<void>("oneclient_open", { signIn }),
};

export const newGame = (g: Partial<Game> & Pick<Game, "name" | "kind" | "target">): Game => ({
  id: g.id ?? `${g.kind}-${Math.random().toString(36).slice(2, 10)}`,
  args: [],
  source: "you",
  favorite: false,
  playtime: 0,
  added: Math.floor(Date.now() / 1000),
  ...g,
});

/** Steam's header picture for a game. */
export const steamArt = (appid: string) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`;

export const hours = (s: number) => (s < 60 ? "not played yet" : s < 3600 ? `${Math.round(s / 60)} min played` : `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} h played`);

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
