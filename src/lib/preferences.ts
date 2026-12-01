import { invoke } from "@tauri-apps/api/core";
import { load } from "@tauri-apps/plugin-store";
import {
  DEFAULT_PREFERENCES,
  type GamePreferences,
} from "@/features/library/types";

const STORE_NAME = "nyx-settings.json";
const STORE_KEY = "preferences";
let saveQueue: Promise<void> = Promise.resolve();

export async function loadPreferences(): Promise<GamePreferences> {
  try {
    const store = await load(STORE_NAME, {
      defaults: { [STORE_KEY]: DEFAULT_PREFERENCES },
      autoSave: false,
    });
    const value = await store.get<unknown>(STORE_KEY);
    if (value === undefined) {
      const defaults = { ...DEFAULT_PREFERENCES };
      await store.set(STORE_KEY, defaults);
      await store.save();
      return defaults;
    }
    if (!value || typeof value !== "object")
      throw new Error("Nyx settings are not a valid preferences object.");
    const candidate = value as Partial<GamePreferences>;
    const mappings = candidate.executableByGame;
    if (
      !mappings ||
      typeof mappings !== "object" ||
      Array.isArray(mappings) ||
      Object.values(mappings).some((path) => typeof path !== "string") ||
      !Array.isArray(candidate.favorites) ||
      candidate.favorites.some((path) => typeof path !== "string") ||
      !Array.isArray(candidate.recent) ||
      candidate.recent.some((path) => typeof path !== "string") ||
      typeof candidate.soundEnabled !== "boolean" ||
      (candidate.libraryPaths !== undefined &&
        (!Array.isArray(candidate.libraryPaths) ||
          candidate.libraryPaths.some((path) => typeof path !== "string"))) ||
      (candidate.vibrationEnabled !== undefined &&
        typeof candidate.vibrationEnabled !== "boolean")
    ) {
      throw new Error("Nyx settings are incomplete or damaged.");
    }
    const restored = {
      ...candidate,
      libraryPaths: candidate.libraryPaths ?? [...DEFAULT_PREFERENCES.libraryPaths],
      vibrationEnabled: candidate.vibrationEnabled ?? true,
    } as GamePreferences;
    await store.set(STORE_KEY, restored);
    await store.save();
    return restored;
  } catch (error) {
    let backup = "";
    try {
      backup = await invoke<string>("backup_preferences_file");
    } catch (backupError) {
      backup = `Settings backup failed: ${String(backupError)}`;
    }
    throw new Error(`Could not load saved settings. ${String(error)} ${backup}`);
  }
}

export function savePreferences(value: GamePreferences) {
  const saving = saveQueue.then(async () => {
    const store = await load(STORE_NAME, { autoSave: true });
    await store.set(STORE_KEY, value);
    await store.save();
  });
  saveQueue = saving.catch(() => {});
  return saving;
}
