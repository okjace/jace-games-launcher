//! Finds well-known games and launchers already on this computer (Minecraft, Jace
//! Launcher, Prism, other stores), so they can be added with one click.

use serde::Serialize;
use std::path::PathBuf;

#[derive(Serialize, Clone, Debug)]
pub struct Found {
    pub name: String,
    /// "app" (a program) or "link" (opened with a link, like minecraft:).
    pub kind: String,
    pub target: String,
    pub args: Vec<String>,
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

fn on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).map(|d| d.join(name)).find(|p| p.is_file())
}

fn app(name: &str, path: PathBuf) -> Option<Found> {
    path.exists().then(|| Found { name: name.into(), kind: "app".into(), target: path.to_string_lossy().into(), args: vec![] })
}

pub fn scan() -> Vec<Found> {
    let mut out: Vec<Option<Found>> = vec![];
    #[cfg(target_os = "windows")]
    {
        let env = |k: &str| std::env::var(k).map(PathBuf::from).unwrap_or_default();
        let (local, pf86, pf) = (env("LOCALAPPDATA"), env("ProgramFiles(x86)"), env("ProgramFiles"));
        out.push(app("Jace Launcher (Minecraft)", local.join("Programs/Jace Launcher/JaceLauncher.exe")));
        out.push(app("Minecraft Launcher", pf86.join("Minecraft Launcher/MinecraftLauncher.exe")));
        out.push(app("Minecraft Launcher", pf.join("Minecraft Launcher/MinecraftLauncher.exe")));
        out.push(app("Prism Launcher (Minecraft)", local.join("Programs/PrismLauncher/prismlauncher.exe")));
        out.push(app("Epic Games Launcher", pf86.join("Epic Games/Launcher/Portal/Binaries/Win64/EpicGamesLauncher.exe")));
        out.push(app("Battle.net", pf86.join("Battle.net/Battle.net Launcher.exe")));
        out.push(app("GOG Galaxy", pf86.join("GOG Galaxy/GalaxyClient.exe")));
        out.push(app("EA app", pf.join("Electronic Arts/EA Desktop/EA Desktop/EALauncher.exe")));
        out.push(app("Ubisoft Connect", pf86.join("Ubisoft/Ubisoft Game Launcher/UbisoftConnect.exe")));
        out.push(app("Roblox", local.join("Roblox/Versions/RobloxPlayerLauncher.exe")));
        // The Microsoft Store Minecraft (Bedrock) opens with its link.
        if local.join("Packages/Microsoft.MinecraftUWP_8wekyb3d8bbwe").exists() {
            out.push(Some(Found { name: "Minecraft (Bedrock)".into(), kind: "link".into(), target: "minecraft:".into(), args: vec![] }));
        }
    }
    #[cfg(target_os = "macos")]
    {
        for apps in [PathBuf::from("/Applications"), home().join("Applications")] {
            out.push(app("Jace Launcher (Minecraft)", apps.join("Jace Launcher.app")));
            out.push(app("Minecraft Launcher", apps.join("Minecraft.app")));
            out.push(app("Prism Launcher (Minecraft)", apps.join("Prism Launcher.app")));
            out.push(app("Epic Games Launcher", apps.join("Epic Games Launcher.app")));
            out.push(app("Battle.net", apps.join("Battle.net.app")));
            out.push(app("GOG Galaxy", apps.join("GOG Galaxy.app")));
            out.push(app("Roblox", apps.join("Roblox.app")));
        }
    }
    #[cfg(target_os = "linux")]
    {
        let h = home();
        out.push(app("Jace Launcher (Minecraft)", h.join("Applications/JaceLauncher.AppImage")));
        for (name, bin) in [("Minecraft Launcher", "minecraft-launcher"), ("Prism Launcher (Minecraft)", "prismlauncher"), ("Lutris", "lutris"), ("Heroic Games Launcher", "heroic"), ("Itch", "itch")] {
            out.push(on_path(bin).and_then(|p| app(name, p)));
        }
        let flatpaks = [("Minecraft Launcher", "com.mojang.Minecraft"), ("Prism Launcher (Minecraft)", "org.prismlauncher.PrismLauncher"), ("Heroic Games Launcher", "com.heroicgameslauncher.hgl"), ("Lutris", "net.lutris.Lutris")];
        for (name, id) in flatpaks {
            let installed = [h.join(".local/share/flatpak/app").join(id), PathBuf::from("/var/lib/flatpak/app").join(id)].iter().any(|p| p.exists());
            if installed {
                out.push(on_path("flatpak").map(|f| Found { name: name.into(), kind: "app".into(), target: f.to_string_lossy().into(), args: vec!["run".into(), id.into()] }));
            }
        }
    }
    // Jace OneClient, wherever it's installed (src/oneclient.rs knows every system's places)
    if let Some(path) = crate::oneclient::find() {
        let path = path.to_string_lossy().to_string();
        out.insert(0, Some(Found { name: "Jace OneClient (Minecraft)".into(), kind: "app".into(), target: path, args: vec![] }));
    }
    let _ = home;
    let _ = on_path;
    let mut found: Vec<Found> = vec![];
    for f in out.into_iter().flatten() {
        if !found.iter().any(|x| x.name == f.name) {
            found.push(f);
        }
    }
    found
}
