"use client";

import { Button } from "@heroui/react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDirectory } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  Heart,
  Image as ImageIcon,
  LoaderCircle,
  Minus,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Square,
  Vibrate,
  VibrateOff,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import gsap from "gsap";
import { createPortal } from "react-dom";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  DEFAULT_PREFERENCES,
  type GameFolder,
  type GamePreferences,
} from "./types";
import {
  clearSteamGridDBKey,
  downloadSteamGridDBArtwork,
  hasSteamGridDBKey,
  isTauri,
  launchGame,
  saveSteamGridDBKey,
  scanGame,
  scanGames,
  searchSteamGridDBArtwork,
  searchSteamGridDBGames,
  type SteamGridDBArtwork,
  type SteamGridDBGame,
} from "@/lib/tauri";
import { loadPreferences, savePreferences } from "@/lib/preferences";
import { playCue } from "@/lib/audio";
import { useStartupAnimation } from "@/lib/animations";
import { useGamepad, type PadAction } from "@/lib/gamepad";
import NyxMark from "./NyxMark";

type Filter = "all" | "favorites" | "recent";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All Games" },
  { id: "favorites", label: "Favorites" },
  { id: "recent", label: "Recent" },
];

async function createBackdropThumbnail(source: string) {
  const image = new Image();
  image.src = convertFileSrc(source);
  await image.decode();

  const width = Math.min(256, image.naturalWidth);
  const height = Math.max(
    1,
    Math.round((image.naturalHeight * width) / image.naturalWidth),
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create an artwork thumbnail canvas.");
  context.drawImage(image, 0, 0, width, height);
  const [red, green, blue] = context.getImageData(
    Math.floor(width / 2),
    Math.floor(height / 2),
    1,
    1,
  ).data;
  return {
    thumbnail: canvas.toDataURL("image/webp", 0.78),
    tint: `rgba(${red}, ${green}, ${blue}, .48)`,
  };
}

export default function LibraryScreen() {
  const [games, setGames] = useState<GameFolder[]>([]);
  const [preferences, setPreferences] =
    useState<GamePreferences>(DEFAULT_PREFERENCES);
  const preferencesRef = useRef(preferences);
  const preferencesLoaded = useRef(false);
  const libraryRequestId = useRef(0);
  const filtersRef = useRef<HTMLElement>(null);
  const activeFilterPillRef = useRef<HTMLSpanElement>(null);
  const activeFilterPillReady = useRef(false);
  const [activePath, setActivePath] = useState("");
  const lastCarouselWheelAt = useRef(0);
  const [filter, setFilter] = useState<Filter>("all");
  const deferredFilter = useDeferredValue(filter);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [scanError, setScanError] = useState("");
  const [notice, setNotice] = useState("");
  const [intro, setIntro] = useState(true);
  const [backdropImages, setBackdropImages] = useState<{
    previous: string | null;
    current: string | null;
  }>({ previous: null, current: null });
  const [controllerMode, setControllerMode] = useState(false);
  const [backHoldProgress, setBackHoldProgress] = useState(0);
  const [gameOpen, setGameOpen] = useState(false);
  const [exePickerOpen, setExePickerOpen] = useState(false);
  const [exeOptionIndex, setExeOptionIndex] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [artTint, setArtTint] = useState("rgba(42, 126, 150, .34)");
  const [artworkOpen, setArtworkOpen] = useState(false);
  const [librarySettingsOpen, setLibrarySettingsOpen] = useState(false);
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [artworkQuery, setArtworkQuery] = useState("");
  const [gameMatches, setGameMatches] = useState<SteamGridDBGame[]>([]);
  const [sgdbGame, setSgdbGame] = useState<SteamGridDBGame | null>(null);
  const [artworkOptions, setArtworkOptions] = useState<SteamGridDBArtwork[]>(
    [],
  );
  const [artworkBusy, setArtworkBusy] = useState(false);
  const [artworkError, setArtworkError] = useState("");
  const artworkDialog = useRef<HTMLDialogElement>(null);
  const librarySettingsDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void)[] = [];
    let cancelled = false;
    void Promise.all([
      listen("game-started", () => setGameOpen(true)),
      listen("game-exited", () => setGameOpen(false)),
    ]).then((stopListening) => {
      if (cancelled) stopListening.forEach((stop) => stop());
      else unlisten = stopListening;
    }).catch((error: unknown) => {
      setGameOpen(false);
      setNotice(`Could not monitor game state: ${String(error)}`);
    });
    return () => {
      cancelled = true;
      unlisten.forEach((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const showCursor = (event: PointerEvent) => {
      if (event.pointerType === "mouse" || event.pointerType === "pen")
        setControllerMode(false);
    };
    window.addEventListener("pointermove", showCursor);
    window.addEventListener("pointerdown", showCursor);
    return () => {
      window.removeEventListener("pointermove", showCursor);
      window.removeEventListener("pointerdown", showCursor);
    };
  }, []);

  const placePill = useCallback((animate: boolean) => {
    const pill = activeFilterPillRef.current;
    const active = filtersRef.current?.querySelector<HTMLElement>(
      '[aria-pressed="true"]',
    );
    if (!pill || !active) return;
    const x = active.offsetLeft;
    const width = active.offsetWidth;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate || !activeFilterPillReady.current || reduce) {
      gsap.killTweensOf(pill);
      gsap.set(pill, { x, width, opacity: 1 });
      activeFilterPillReady.current = true;
      return;
    }
    gsap.to(pill, {
      x, width, opacity: 1,
      duration: 0.3,
      ease: "power3.out",
      overwrite: "auto",
    });
  }, []);

  useEffect(() => {
    placePill(true);
  }, [filter, placePill]);

  useEffect(() => {
    const filters = filtersRef.current;
    const pill = activeFilterPillRef.current;
    if (!filters) return;
    const observer = new ResizeObserver(() => placePill(false));
    observer.observe(filters);
    return () => {
      observer.disconnect();
      if (pill) gsap.killTweensOf(pill);
    };
  }, [placePill]);

  const updatePreferences = useCallback(
    (change: (old: GamePreferences) => GamePreferences) => {
      const next = change(preferencesRef.current);
      preferencesRef.current = next;
      setPreferences(next);
      if (!preferencesLoaded.current) {
        setNotice("Settings were changed for this session but were not saved because the saved settings could not be loaded.");
      } else if (isTauri())
        void savePreferences(next).catch((error) =>
          setNotice(`Could not save Nyx settings: ${String(error)}`),
        );
    },
    [],
  );

  const readLibrary = useCallback(async (includePreferences = false) => {
    const requestId = ++libraryRequestId.current;
    if (!isTauri()) {
      setScanError(
        "Open Nyx as the desktop app to scan your configured local library folders. The browser preview cannot read local drives.",
      );
      setPreferencesReady(true);
      setLoading(false);
      preferencesLoaded.current = true;
      return;
    }
    setLoading(true);
    setScanError("");
    if (includePreferences) {
      const preferenceResult = await loadPreferences().then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      if (requestId !== libraryRequestId.current) return;
      if (preferenceResult.ok) {
        preferencesLoaded.current = true;
        const restored = preferenceResult.value;
        preferencesRef.current = restored;
        setPreferences(restored);
      } else {
        setNotice(
          `Nyx could not load saved settings: ${String(preferenceResult.error)}`,
        );
      }
      setPreferencesReady(true);
    }
    const libraryResult = await scanGames().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    if (requestId !== libraryRequestId.current) return;
    if (libraryResult.ok) {
      setGames(libraryResult.value.games);
      setActivePath((current) =>
        libraryResult.value.games.some((game) => game.path === current)
          ? current
          : (libraryResult.value.games[0]?.path ?? ""),
      );
      if (libraryResult.value.warnings.length)
        setNotice(libraryResult.value.warnings.join(" · "));
      setScanError("");
      if (includePreferences) {
        const stale = Object.entries(
          preferencesRef.current.executableByGame,
        ).some(([path, executable]) => {
          const game = libraryResult.value.games.find((item) => item.path === path);
          return (
            game && !game.executables.some((item) => item.path === executable)
          );
        });
        if (stale)
          setNotice(
            "A saved launch file could not be found. Choose a current executable for that game.",
          );
      }
    } else {
      setScanError(String(libraryResult.error));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(preference.matches);
    const updateMotion = () => setReducedMotion(preference.matches);
    preference.addEventListener("change", updateMotion);
    void readLibrary(true);
    return () => preference.removeEventListener("change", updateMotion);
  }, [readLibrary]);

  const startupCuePlayed = useRef(false);
  useEffect(() => {
    if (!preferencesReady || startupCuePlayed.current) return;
    startupCuePlayed.current = true;
    if (preferences.soundEnabled && isTauri()) playCue("launch", true);
  }, [preferences.soundEnabled, preferencesReady]);

  const visibleGames = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    let result = games.filter((game) =>
      game.name.toLocaleLowerCase().includes(needle),
    );
    if (deferredFilter === "favorites")
      result = result.filter((game) =>
        preferences.favorites.includes(game.path),
      );
    if (deferredFilter === "recent")
      result = preferences.recent.flatMap((path) =>
        result.filter((game) => game.path === path),
      );
    return result;
  }, [deferredFilter, games, preferences.favorites, preferences.recent, query]);
  const selected =
    visibleGames.find((game) => game.path === activePath) ?? visibleGames[0];
  const favorite = selected
    ? preferences.favorites.includes(selected.path)
    : false;
  const libraryLocations = preferences.libraryPaths.length
    ? preferences.libraryPaths.join(" · ")
    : "no library folders configured";
  const chosenPath =
    selected &&
    selected.executables.some(
      (exe) => exe.path === preferences.executableByGame[selected.path],
    )
      ? preferences.executableByGame[selected.path]
      : selected?.executables.length === 1
        ? selected.executables[0].path
        : "";
  const selectedExe = selected?.executables.find(
    (exe) => exe.path === chosenPath,
  );
  const openExePicker = useCallback(() => {
    if (!selected) return;
    const selectedIndex = selected.executables.findIndex(
      (exe) => exe.path === chosenPath,
    );
    setExeOptionIndex(Math.max(0, selectedIndex));
    setExePickerOpen(true);
  }, [chosenPath, selected]);
  const closeExePicker = useCallback(() => setExePickerOpen(false), []);
  const chooseExecutable = useCallback(
    (path: string) => {
      if (selected)
        updatePreferences((old) => ({
          ...old,
          executableByGame: {
            ...old.executableByGame,
            [selected.path]: path,
          },
        }));
      setExePickerOpen(false);
    },
    [selected, updatePreferences],
  );

  useEffect(() => {
    let cancelled = false;
    let fadeTimer: number | undefined;
    const setCurrent = (current: string | null) => {
      setBackdropImages((previous) => ({ previous: previous.current, current }));
      fadeTimer = window.setTimeout(() => {
        setBackdropImages((state) =>
          state.current === current ? { ...state, previous: null } : state,
        );
      }, 420);
    };

    if (!selected?.coverPath) {
      setArtTint("rgba(42, 126, 150, .34)");
      setCurrent(null);
    }
    else
      void createBackdropThumbnail(selected.coverPath)
        .then(({ thumbnail, tint }) => {
          if (!cancelled) {
            setArtTint(tint);
            setCurrent(thumbnail);
          }
        })
        .catch((error: unknown) => {
          if (!cancelled)
            setNotice(`Could not prepare backdrop artwork: ${String(error)}`);
        });

    return () => {
      cancelled = true;
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
    };
  }, [selected?.coverPath]);

  useEffect(() => {
    const dialog = artworkDialog.current;
    if (artworkOpen) {
      if (dialog && !dialog.open) dialog.showModal();
      if (isTauri())
        void hasSteamGridDBKey()
          .then(setApiKeySaved)
          .catch((error) =>
            setArtworkError(
              `Could not check SteamGridDB key: ${String(error)}`,
            ),
          );
    } else if (dialog?.open) dialog.close();
  }, [artworkOpen]);

  useEffect(() => {
    const dialog = librarySettingsDialog.current;
    if (librarySettingsOpen) {
      if (dialog && !dialog.open) dialog.showModal();
    } else if (dialog?.open) dialog.close();
  }, [librarySettingsOpen]);

  const moveSelection = useCallback(
    (delta: number) => {
      if (visibleGames.length <= 1) return false;
      const current = visibleGames.findIndex(
        (game) => game.path === (selected?.path ?? activePath),
      );
      const next =
        (current + delta + visibleGames.length) % visibleGames.length;
      if (visibleGames[next].path === selected?.path) return false;
      setActivePath(visibleGames[next].path);
      playCue("navigate", preferencesRef.current.soundEnabled);
      return true;
    },
    [activePath, selected?.path, visibleGames],
  );

  const startGame = useCallback(() => {
    if (!selected) return false;
    if (!chosenPath) {
      setNotice(
        selected.executables.length
          ? "Choose a game executable before launching."
          : "No .exe files were found in this game folder.",
      );
      return false;
    }
    setNotice("");
    if (isTauri()) setGameOpen(true);
    playCue("launch", preferencesRef.current.soundEnabled);
    void launchGame(chosenPath)
      .then(() =>
        updatePreferences((old) => ({
          ...old,
          recent: [
            selected.path,
            ...old.recent.filter((path) => path !== selected.path),
          ].slice(0, 20),
        })),
      )
      .catch((error) => {
        setGameOpen(false);
        setNotice(
          `Could not launch ${selectedExe?.name ?? selected.name}: ${String(error)}`,
        );
      });
    return true;
  }, [chosenPath, selected, selectedExe?.name, updatePreferences]);

  const focusStep = useCallback(
    (direction: -1 | 1, scope?: ParentNode | null) => {
      const root: ParentNode =
        scope ??
        (artworkOpen && artworkDialog.current?.open
          ? artworkDialog.current
          : document);
      const controls = Array.from(
        root.querySelectorAll<HTMLElement>(
          "button:not(:disabled):not(.window-control), input:not(:disabled), select:not(:disabled)",
        ),
      ).filter(
        (control) =>
          control.getClientRects().length > 0 &&
          !control.closest(
            ".carousel-card.is-far-before, .carousel-card.is-far-after",
          ),
      );
      if (!controls.length) return false;
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const target = controls[
        (index + direction + controls.length) % controls.length
      ];
      if (!target) return false;
      target.focus();
      return true;
    },
    [artworkOpen],
  );

  const controlWindow = useCallback(
    async (action: "minimize" | "toggleMaximize" | "close") => {
      if (!isTauri()) return;
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const appWindow = getCurrentWindow();
        await appWindow[action]();
      } catch (error) {
        setNotice(
          `Could not ${action === "toggleMaximize" ? "resize" : action} the Nyx window: ${String(error)}`,
        );
      }
    },
    [],
  );
  const handleBackHoldProgress = useCallback(
    (progress: number) => {
      setBackHoldProgress(progress);
      if (progress >= 1) void controlWindow("close");
    },
    [controlWindow],
  );

  const handleGamepadAction = useCallback(
    (action: PadAction) => {
      setControllerMode(true);
      if (intro) {
        if (action === "confirm" || action === "start") {
          setIntro(false);
          return true;
        }
        return false;
      }
      if (action === "rescan") {
        if (loading) return false;
        void readLibrary();
        return true;
      }
      if (artworkOpen) {
        if (action === "back") {
          setArtworkOpen(false);
          return true;
        }
        if (action === "left" || action === "up") return focusStep(-1);
        if (action === "right" || action === "down") return focusStep(1);
        if (action === "confirm") {
          const focused = document.activeElement;
          if (
            focused instanceof HTMLElement &&
            focused.matches("button, input, select")
          ) {
            focused.click();
            return true;
          }
        }
        return false;
      }
      if (librarySettingsOpen) {
        if (action === "back") {
          setLibrarySettingsOpen(false);
          return true;
        }
        if (action === "left" || action === "up")
          return focusStep(-1, librarySettingsDialog.current);
        if (action === "right" || action === "down")
          return focusStep(1, librarySettingsDialog.current);
        if (action === "confirm") {
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && focused.matches("button")) {
            focused.click();
            return true;
          }
        }
        return false;
      }
      if (action === "options") {
        const executableSelect =
          document.querySelector<HTMLButtonElement>("#exe-select");
        if (executableSelect) {
          executableSelect.focus();
          return true;
        }
        setNotice("This game has no alternate executable to select.");
        return false;
      }
      if (exePickerOpen) {
        if (action === "back") {
          closeExePicker();
          return true;
        }
        if (action === "up" || action === "down") {
          if (!selected?.executables.length) return false;
          const direction = action === "up" ? -1 : 1;
          setExeOptionIndex(
            (index) =>
              (index + direction + selected.executables.length) %
              selected.executables.length,
          );
          return true;
        }
        if (action === "confirm") {
          const executable = selected?.executables[exeOptionIndex];
          if (!executable) return false;
          chooseExecutable(executable.path);
          return true;
        }
        return false;
      }
      if (action === "previous-tab" || action === "next-tab") {
        setFilter((current) => {
          const index = FILTERS.findIndex(({ id }) => id === current);
          const direction = action === "previous-tab" ? -1 : 1;
          return FILTERS[
            (index + direction + FILTERS.length) % FILTERS.length
          ].id;
        });
        playCue("navigate", preferencesRef.current.soundEnabled);
        return true;
      }
      if (action === "left" || action === "right")
        return moveSelection(action === "left" ? -1 : 1);
      if (action === "up" || action === "down")
        return focusStep(action === "up" ? -1 : 1);
      if (action === "confirm") {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && focused.id === "exe-select") {
          openExePicker();
          return true;
        }
        if (
          focused instanceof HTMLElement &&
          focused.matches(".carousel-card.is-active")
        )
          return startGame();
        if (
          focused instanceof HTMLElement &&
          focused !== document.body &&
          focused.matches("button, input, select")
        ) {
          focused.click();
          return true;
        }
        return startGame();
      }
      if (action === "start") return startGame();
      if (action === "back") {
        if (filter === "all" && !query) return false;
        setFilter("all");
        setQuery("");
        return true;
      }
      return false;
    },
    [
      artworkOpen,
      librarySettingsOpen,
      chooseExecutable,
      closeExePicker,
      exeOptionIndex,
      exePickerOpen,
      filter,
      focusStep,
      intro,
      loading,
      moveSelection,
      query,
      readLibrary,
      openExePicker,
      selected,
      startGame,
    ],
  );
  const connected = useGamepad(
    handleGamepadAction,
    preferences.vibrationEnabled,
    setNotice,
    !gameOpen,
    handleBackHoldProgress,
  );

  useEffect(() => {
    if (!connected) setControllerMode(false);
  }, [connected]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (intro && ["Enter", " ", "Escape"].includes(event.key)) {
        event.preventDefault();
        setIntro(false);
        return;
      }
      if (librarySettingsOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setLibrarySettingsOpen(false);
        }
        return;
      }
      if (artworkOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setArtworkOpen(false);
          return;
        }
        if (
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        )
          return;
        if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          event.preventDefault();
          focusStep(-1);
        }
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          event.preventDefault();
          focusStep(1);
        }
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)
      )
        return;
      if (
        event.key === "Enter" &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const target = event.target;
        const button =
          target instanceof HTMLElement ? target.closest("button") : null;
        if (!button || button.matches(".carousel-card.is-active")) {
          event.preventDefault();
          void startGame();
        }
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        moveSelection(-1);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        moveSelection(1);
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        focusStep(-1);
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusStep(1);
      }
      if (event.key === "Escape") {
        setFilter("all");
        setQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    artworkOpen,
    focusStep,
    intro,
    librarySettingsOpen,
    moveSelection,
    startGame,
  ]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const introRef = useStartupAnimation(
    () => setIntro(false),
    reducedMotion,
    intro && preferencesReady,
    !loading && preferencesReady,
  );
  const activeIndex = selected
    ? visibleGames.findIndex((game) => game.path === selected.path)
    : 0;
  const beginWindowDrag = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      (event.target instanceof HTMLElement &&
        event.target.closest(".window-controls")) ||
      !isTauri()
    )
      return;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
      .catch((error) =>
        setNotice(`Could not move the Nyx window: ${String(error)}`),
      );
  }, []);
  const openArtworkPicker = () => {
    if (!selected) return;
    setArtworkQuery(
      selected.name.replaceAll("-", " ").replace(/\s+/g, " ").trim(),
    );
    setGameMatches([]);
    setSgdbGame(null);
    setArtworkOptions([]);
    setArtworkError("");
    setArtworkOpen(true);
  };
  const searchArtworkGames = async () => {
    setArtworkBusy(true);
    setArtworkError("");
    try {
      const matches = await searchSteamGridDBGames(artworkQuery);
      setGameMatches(matches);
      setSgdbGame(null);
      setArtworkOptions([]);
      if (!matches.length)
        setNotice("SteamGridDB did not find a matching game.");
    } catch (error) {
      setArtworkError(String(error));
    } finally {
      setArtworkBusy(false);
    }
  };
  const chooseArtworkGame = async (game: SteamGridDBGame) => {
    setSgdbGame(game);
    setArtworkBusy(true);
    setArtworkError("");
    try {
      const options = await searchSteamGridDBArtwork(game.id);
      setArtworkOptions(options);
      if (!options.length)
        setNotice(`SteamGridDB has no portrait artwork for ${game.name}.`);
    } catch (error) {
      setArtworkError(String(error));
    } finally {
      setArtworkBusy(false);
    }
  };
  const saveApiKey = async () => {
    setArtworkBusy(true);
    setArtworkError("");
    try {
      await saveSteamGridDBKey(apiKeyDraft);
      setApiKeyDraft("");
      setApiKeySaved(true);
      setNotice("SteamGridDB API key saved in Windows Credential Manager.");
    } catch (error) {
      setArtworkError(String(error));
    } finally {
      setArtworkBusy(false);
    }
  };
  const removeApiKey = async () => {
    setArtworkBusy(true);
    setArtworkError("");
    try {
      await clearSteamGridDBKey();
      setApiKeySaved(false);
      setGameMatches([]);
      setSgdbGame(null);
      setArtworkOptions([]);
      setNotice("SteamGridDB API key removed.");
    } catch (error) {
      setArtworkError(String(error));
    } finally {
      setArtworkBusy(false);
    }
  };
  const saveArtwork = async (artwork: SteamGridDBArtwork) => {
    if (!selected || !sgdbGame) return;
    setArtworkBusy(true);
    setArtworkError("");
    try {
      await downloadSteamGridDBArtwork(
        selected.path,
        sgdbGame.id,
        artwork.id,
      );
      const refreshed = await scanGame(selected.path);
      if (refreshed.warnings.length)
        setNotice(refreshed.warnings.join(" · "));
      const refreshedGame = refreshed.games[0];
      if (refreshedGame)
        setGames((current) =>
          current.map((game) =>
            game.path === refreshedGame.path ? refreshedGame : game,
          ),
        );
      setArtworkOpen(false);
      if (!refreshed.warnings.length)
        setNotice(`Artwork saved for ${selected.name}.`);
    } catch (error) {
      setArtworkError(String(error));
    } finally {
      setArtworkBusy(false);
    }
  };

  return (
    <div
      className={`app-shell${intro ? "" : " is-ready"}${controllerMode ? " controller-mode" : ""}`}
    >
      {backHoldProgress > 0 && (
        <div className="gamepad-close-progress" role="status" aria-live="polite">
          <span>Hold B / Circle to close Nyx</span>
          <div
            className="gamepad-close-progress-track"
            role="progressbar"
            aria-label="Close Nyx"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(backHoldProgress * 100)}
          >
            <i style={{ transform: `scaleX(${backHoldProgress})` }} />
          </div>
        </div>
      )}
      <div className="ambient" aria-hidden="true" />
      <div className="game-backdrop" aria-hidden="true">
        {backdropImages.previous && (
          <div
            className="backdrop-layer is-previous"
            style={{
              backgroundImage: `radial-gradient(ellipse at 50% 16%, ${artTint}, transparent 63%), url("${backdropImages.previous}")`,
            }}
          />
        )}
        {backdropImages.current && (
          <div
            className="backdrop-layer is-current"
            style={{
              backgroundImage: `radial-gradient(ellipse at 50% 16%, ${artTint}, transparent 63%), url("${backdropImages.current}")`,
            }}
          />
        )}
      </div>
      <header
        className="windowbar"
        onMouseDown={beginWindowDrag}
        onDoubleClick={(event) => {
          if (!(
            event.target instanceof HTMLElement &&
            event.target.closest(".window-controls")
          ))
            void controlWindow("toggleMaximize");
        }}
      >
        <div className="window-brand" data-tauri-drag-region>
          <img src="/nyx-icon.png" alt="" />
          <span data-tauri-drag-region>Nyx</span>
        </div>
        <div className="window-controls" aria-label="Window controls">
          <button
            className="window-control"
            aria-label="Minimize window"
            title="Minimize"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => void controlWindow("minimize")}
          >
            <Minus className="ui-icon" aria-hidden="true" />
          </button>
          <button
            className="window-control"
            aria-label="Maximize or restore window"
            title="Maximize or restore"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => void controlWindow("toggleMaximize")}
          >
            <Square className="ui-icon" aria-hidden="true" />
          </button>
          <button
            className="window-control close"
            aria-label="Close window"
            title="Close"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => void controlWindow("close")}
          >
            <X className="ui-icon" aria-hidden="true" />
          </button>
        </div>
      </header>
      <header className="topbar">
        <div className="topbar-heading">
          <div className="eyebrow">Your collection</div>
          <h2 className="section-title">Game library</h2>
          <div className="library-path" title={preferences.libraryPaths.join("\n")}>
            Library location&nbsp; <strong>{preferences.libraryPaths.length === 1
              ? preferences.libraryPaths[0]
              : preferences.libraryPaths.length
                ? `${preferences.libraryPaths.length} folders`
                : "None added"}</strong>
          </div>
        </div>
        <nav className="filters" ref={filtersRef} aria-label="Library filters">
          <span
            className="filter-indicator"
            ref={activeFilterPillRef}
            aria-hidden="true"
          />
          {FILTERS.map(({ id, label }) => (
            <button
              key={id}
              className="filter-button"
              aria-pressed={filter === id}
              onClick={() => {
                setFilter(id);
                playCue("navigate", preferences.soundEnabled);
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <label className="sr-only" htmlFor="library-search">
            Search games
          </label>
          <input
            id="library-search"
            className="search-field"
            placeholder="Search library…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            className="icon-button sound-button"
            title={
              preferences.soundEnabled
                ? "Mute interface sounds"
                : "Enable interface sounds"
            }
            aria-label={
              preferences.soundEnabled
                ? "Mute interface sounds"
                : "Enable interface sounds"
            }
            aria-pressed={preferences.soundEnabled}
            onClick={() => {
              const enabled = !preferencesRef.current.soundEnabled;
              updatePreferences((old) => ({ ...old, soundEnabled: enabled }));
              playCue("confirm", enabled);
            }}
          >
            {preferences.soundEnabled ? (
              <Volume2 className="ui-icon sound-icon" aria-hidden="true" />
            ) : (
              <VolumeX className="ui-icon sound-icon" aria-hidden="true" />
            )}
          </button>
          <button
            className="icon-button vibration-button"
            title={
              preferences.vibrationEnabled
                ? "Turn controller vibration off"
                : "Turn controller vibration on"
            }
            aria-label={
              preferences.vibrationEnabled
                ? "Turn controller vibration off"
                : "Turn controller vibration on"
            }
            aria-pressed={preferences.vibrationEnabled}
            onClick={() => {
              const enabled = !preferencesRef.current.vibrationEnabled;
              updatePreferences((old) => ({
                ...old,
                vibrationEnabled: enabled,
              }));
            }}
          >
            {preferences.vibrationEnabled ? (
              <Vibrate className="ui-icon" aria-hidden="true" />
            ) : (
              <VibrateOff className="ui-icon" aria-hidden="true" />
            )}
          </button>
          <button
            className="icon-button"
            title="Manage library folders"
            aria-label="Manage library folders"
            onClick={() => setLibrarySettingsOpen(true)}
          >
            <Settings2 className="ui-icon" aria-hidden="true" />
          </button>
          <button
            className={`scan-button${loading ? " is-scanning" : ""}`}
            aria-label={loading ? "Scanning library" : "Rescan library"}
            title={loading ? "Scanning library" : "Rescan library"}
            disabled={loading}
            onClick={() => void readLibrary()}
          >
            {loading ? (
              <LoaderCircle
                className="ui-icon is-spinning"
                aria-hidden="true"
              />
            ) : (
              <RefreshCw className="ui-icon" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <main className="library-stage">
        <section
          className="carousel-wrap"
          aria-label="Game carousel"
          onWheel={(event: ReactWheelEvent<HTMLElement>) => {
            const delta =
              Math.abs(event.deltaX) > Math.abs(event.deltaY)
                ? event.deltaX
                : event.deltaY;
            if (Math.abs(delta) < 8) return;
            event.preventDefault();
            const now = performance.now();
            if (now - lastCarouselWheelAt.current < 220) return;
            lastCarouselWheelAt.current = now;
            moveSelection(delta > 0 ? 1 : -1);
          }}
        >
          {visibleGames.length ? (
            <>
              {visibleGames.map((game, index) => {
                const offset = index - activeIndex;
                if (Math.abs(offset) > 3) return null;
                const position =
                  offset === 0
                    ? "is-active"
                    : offset === -1
                      ? "is-before"
                      : offset === 1
                        ? "is-after"
                        : offset < 0
                          ? "is-far-before"
                          : "is-far-after";
                return (
                  <button
                    key={game.path}
                    type="button"
                    className={`carousel-card ${position}`}
                    aria-label={`Select ${game.name}`}
                    aria-current={offset === 0 ? "true" : undefined}
                    onClick={() => setActivePath(game.path)}
                  >
                    {game.coverPath ? (
                      <img
                        className="card-cover"
                        src={convertFileSrc(game.coverPath)}
                        alt=""
                      />
                    ) : (
                      <div className="card-fallback">
                        {game.iconDataUrl ? (
                          <img
                            className="card-game-icon"
                            src={game.iconDataUrl}
                            alt=""
                          />
                        ) : (
                          <img src="/nyx-icon.png" alt="" />
                        )}
                      </div>
                    )}
                    <span className="card-shade" aria-hidden="true" />
                    {!game.executables.length && (
                      <span className="card-info card-meta">
                        No executable found
                      </span>
                    )}
                  </button>
                );
              })}
              <button
                className="carousel-arrow prev"
                aria-label="Previous game"
                onClick={() => moveSelection(-1)}
              >
                <ChevronLeft className="ui-icon" aria-hidden="true" />
              </button>
              <button
                className="carousel-arrow next"
                aria-label="Next game"
                onClick={() => moveSelection(1)}
              >
                <ChevronRight className="ui-icon" aria-hidden="true" />
              </button>
            </>
          ) : (
            <div className="empty-carousel" role="status">
              <div className="empty-icon">
                {loading ? (
                  <LoaderCircle
                    className="ui-icon is-spinning"
                    aria-hidden="true"
                  />
                ) : scanError ? (
                  <AlertCircle className="ui-icon" aria-hidden="true" />
                ) : games.length ? (
                  <Search className="ui-icon" aria-hidden="true" />
                ) : (
                  <Gamepad2 className="ui-icon" aria-hidden="true" />
                )}
              </div>
              <h3 className="empty-title">
                {loading
                  ? "Checking your library"
                  : scanError
                    ? "Library unavailable"
                    : games.length
                      ? "No games match"
                      : "Your library is waiting"}
              </h3>
              <p className="empty-copy">
                {loading
                  ? `Nyx is scanning your configured library folders: ${libraryLocations}.`
                  : scanError
                    ? "Check that your configured library folders are available, then rescan."
                    : games.length
                      ? "Try another search or library filter."
                      : `Add each game in its own folder inside a configured library folder (${libraryLocations}). Nyx finds local .exe files and artwork named cover, poster, banner, artwork, or folder.`}
              </p>
              {scanError && (
                <div className="error-banner" role="alert">
                  {scanError}
                </div>
              )}
            </div>
          )}
        </section>
        {scanError && games.length > 0 && (
          <div className="error-banner" role="alert">
            Library rescan failed. Showing your last scanned games. {scanError}
          </div>
        )}

        {selected ? (
          <section className="hero-details" aria-live="polite">
            <div className="hero-copy">
              <div className="eyebrow">
                {selected.executables.length
                  ? "Ready to play"
                  : "Game folder detected"}
              </div>
              <h1 key={selected.path} className="game-title">
                {selected.name}
              </h1>
              {selectedExe && (
                <div className="executable-path" title={selectedExe.path}>
                  <span>Selected .exe</span>
                  <code>{selectedExe.path}</code>
                </div>
              )}
              <div className="game-actions">
                <Button
                  className="play-button"
                  variant="primary"
                  onPress={() => void startGame()}
                  isDisabled={!selectedExe || loading}
                >
                  <Play className="ui-icon" aria-hidden="true" />
                  Launch game
                </Button>
                <button
                  className="favorite-button"
                  aria-label={
                    favorite ? "Remove from favorites" : "Add to favorites"
                  }
                  aria-pressed={favorite}
                  onClick={() =>
                    updatePreferences((old) => ({
                      ...old,
                      favorites: favorite
                        ? old.favorites.filter((path) => path !== selected.path)
                        : [...old.favorites, selected.path],
                    }))
                  }
                >
                  <Heart
                    className="ui-icon"
                    aria-hidden="true"
                    fill={favorite ? "currentColor" : "none"}
                  />
                </button>
                <button
                  className="secondary-button artwork-button"
                  onClick={openArtworkPicker}
                >
                  <ImageIcon className="ui-icon" aria-hidden="true" />
                  Find artwork
                </button>
                {selected.executables.length > 1 && (
                  <div className="select-executable-wrap">
                    <button
                      id="exe-select"
                      className="select-executable"
                      type="button"
                      aria-label="Choose game executable"
                      aria-haspopup="listbox"
                      aria-expanded={exePickerOpen}
                      aria-controls="exe-options"
                      aria-activedescendant={
                        exePickerOpen ? `exe-option-${exeOptionIndex}` : undefined
                      }
                      onClick={() =>
                        exePickerOpen ? closeExePicker() : openExePicker()
                      }
                      onKeyDown={(event) => {
                        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                          event.preventDefault();
                          if (!exePickerOpen) openExePicker();
                          else {
                            const direction = event.key === "ArrowUp" ? -1 : 1;
                            setExeOptionIndex(
                              (index) =>
                                (index + direction + selected.executables.length) %
                                selected.executables.length,
                            );
                          }
                        } else if (event.key === "Escape" && exePickerOpen) {
                          event.preventDefault();
                          closeExePicker();
                        } else if (
                          (event.key === "Enter" || event.key === " ") &&
                          exePickerOpen
                        ) {
                          event.preventDefault();
                          const executable = selected.executables[exeOptionIndex];
                          if (executable) chooseExecutable(executable.path);
                        }
                      }}
                    >
                      {selectedExe?.name ?? "Choose launch file…"}
                    </button>
                    <ChevronDown
                      className="select-executable-chevron ui-icon"
                      aria-hidden="true"
                    />
                    {exePickerOpen && (
                      <div
                        id="exe-options"
                        className="select-executable-options"
                        role="listbox"
                        aria-label="Available game executables"
                      >
                        {selected.executables.map((exe, index) => (
                          <button
                            key={exe.path}
                            type="button"
                            className="select-executable-option"
                            id={`exe-option-${index}`}
                            role="option"
                            aria-selected={index === exeOptionIndex}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setExeOptionIndex(index)}
                            onClick={() => chooseExecutable(exe.path)}
                          >
                            <span className="select-executable-option-name">
                              {exe.name}
                            </span>
                            <small className="select-executable-option-path">
                              {exe.path}
                            </small>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="stats-panel" aria-label="Local game information">
              <div className="stat-cell">
                <div className="stat-label">Library</div>
                <div className="stat-value">
                  {games.length} game{games.length === 1 ? "" : "s"}
                </div>
              </div>
              <div className="stat-cell">
                <div className="stat-label">Last played</div>
                <div className="stat-value">
                  {preferences.recent.includes(selected.path)
                    ? "Recently"
                    : "Not yet"}
                </div>
              </div>
            </div>
          </section>
        ) : (
          !loading && (
            <div className="hero-details">
              <div className="hero-copy">
                <div className="eyebrow">Local library</div>
                <h1 className="game-title">
                  {visibleGames.length ? "Choose a game" : ""}
                </h1>
              </div>
            </div>
          )
        )}
      </main>

      <footer className="bottom-bar">
        <div className="status-group">
          <span>
            <i
              className={`status-dot ${!scanError && !loading ? "ready" : ""}`}
            />
            {loading
              ? "Scanning library folders"
              : scanError
                ? "Drive unavailable"
                : `${games.length} game folders`}
          </span>
          <span>Local library</span>
        </div>
        <div className="controller-hints">
          <span className="controller-pill">
            <Gamepad2 className="ui-icon" aria-hidden="true" />
            {connected ? "Controller connected" : "Controller disconnected"}
          </span>
        </div>
      </footer>

      {notice && typeof document !== "undefined" &&
        createPortal(
          <div className="nyx-toast" role="status">
            {notice}
          </div>,
          document.body,
        )}
      <dialog
        ref={artworkDialog}
        className="artwork-dialog"
        aria-labelledby="artwork-title"
        onCancel={(event) => {
          event.preventDefault();
          setArtworkOpen(false);
        }}
        onClose={() => setArtworkOpen(false)}
      >
        <div className="artwork-panel">
          <header className="artwork-heading">
            <div>
              <div className="eyebrow">Artwork lookup</div>
              <h2 id="artwork-title">Find cover art</h2>
            </div>
            <button
              className="icon-button"
              aria-label="Close artwork search"
              onClick={() => setArtworkOpen(false)}
            >
              <X className="ui-icon" aria-hidden="true" />
            </button>
          </header>
          <section className="api-key-box" aria-label="SteamGridDB API key">
            <div className="api-key-copy">
              <strong>
                {apiKeySaved ? "SteamGridDB connected" : "Connect SteamGridDB"}
              </strong>
              <span>
                Get your personal key at
                https://www.steamgriddb.com/profile/preferences/api. Nyx stores
                it in Windows Credential Manager.
              </span>
            </div>
            {apiKeySaved ? (
              <button
                className="secondary-button"
                disabled={artworkBusy}
                onClick={() => void removeApiKey()}
              >
                Remove key
              </button>
            ) : (
              <div className="api-key-entry">
                <label className="sr-only" htmlFor="sgdb-api-key">
                  SteamGridDB API key
                </label>
                <input
                  id="sgdb-api-key"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Paste API key"
                  value={apiKeyDraft}
                  onChange={(event) => setApiKeyDraft(event.target.value)}
                />
                <button
                  className="secondary-button"
                  disabled={!apiKeyDraft.trim() || artworkBusy}
                  onClick={() => void saveApiKey()}
                >
                  Save key
                </button>
              </div>
            )}
          </section>
          <form
            className="artwork-search"
            onSubmit={(event) => {
              event.preventDefault();
              void searchArtworkGames();
            }}
          >
            <label className="sr-only" htmlFor="artwork-query">
              Game title
            </label>
            <input
              id="artwork-query"
              value={artworkQuery}
              onChange={(event) => setArtworkQuery(event.target.value)}
              placeholder="Search game title"
            />
            <button
              className="secondary-button"
              disabled={!apiKeySaved || !artworkQuery.trim() || artworkBusy}
            >
              <Search className="ui-icon" aria-hidden="true" />
              {artworkBusy ? "Searching…" : "Search"}
            </button>
          </form>
          {artworkError && (
            <div className="error-banner artwork-error" role="alert">
              {artworkError}
            </div>
          )}
          {!!gameMatches.length && (
            <section className="artwork-results" aria-label="Matching games">
              <h3>Choose the matching game</h3>
              <div className="artwork-game-list">
                {gameMatches.map((game) => (
                  <button
                    key={game.id}
                    className="secondary-button"
                    aria-pressed={sgdbGame?.id === game.id}
                    disabled={artworkBusy}
                    onClick={() => void chooseArtworkGame(game)}
                  >
                    {game.name}
                    {game.verified ? " · Verified" : ""}
                  </button>
                ))}
              </div>
            </section>
          )}
          {!!artworkOptions.length && (
            <section className="artwork-results" aria-label="Available covers">
              <h3>Choose a cover for {sgdbGame?.name}</h3>
              <div className="artwork-grid">
                {artworkOptions.map((artwork) => (
                  <button
                    key={artwork.id}
                    className="artwork-choice"
                    disabled={artworkBusy}
                    onClick={() => void saveArtwork(artwork)}
                  >
                    <img src={artwork.thumb} alt="" />
                    <span>{artwork.name}</span>
                    <small>{artwork.dimensions}</small>
                  </button>
                ))}
              </div>
            </section>
          )}
          {artworkBusy && (
            <div className="artwork-loading" role="status">
              <LoaderCircle
                className="ui-icon is-spinning"
                aria-hidden="true"
              />
              Contacting SteamGridDB…
            </div>
          )}
          {!apiKeySaved && (
            <p className="artwork-offline-note">
              The existing local artwork remains available. Internet is used
              only when you search or download a cover.
            </p>
          )}
        </div>
      </dialog>
      <dialog
        ref={librarySettingsDialog}
        className="artwork-dialog library-settings-dialog"
        aria-labelledby="library-settings-title"
        onCancel={(event) => {
          event.preventDefault();
          setLibrarySettingsOpen(false);
        }}
        onClose={() => setLibrarySettingsOpen(false)}
      >
        <div className="artwork-panel">
          <header className="artwork-heading">
            <div>
              <div className="eyebrow">Library settings</div>
              <h2 id="library-settings-title">Game folders</h2>
            </div>
            <button
              className="icon-button"
              aria-label="Close library settings"
              onClick={() => setLibrarySettingsOpen(false)}
            >
              <X className="ui-icon" aria-hidden="true" />
            </button>
          </header>
          <p className="artwork-offline-note">
            Nyx scans each folder for game directories. Add or remove locations to match where your games are installed.
          </p>
          <div className="library-folder-list">
            {!preferences.libraryPaths.length && (
              <p className="artwork-offline-note">No folders added yet.</p>
            )}
            {preferences.libraryPaths.map((path) => (
              <div className="library-folder-row" key={path}>
                <span title={path}>{path}</span>
                <button
                  className="secondary-button"
                  onClick={() => {
                    const nextPaths = preferences.libraryPaths.filter((item) => item !== path);
                    updatePreferences((old) => ({ ...old, libraryPaths: nextPaths }));
                    void readLibrary();
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button
            className="play-button library-add-button"
            onClick={async () => {
              try {
                const chosen = await openDirectory({ directory: true, multiple: false });
                if (!chosen || Array.isArray(chosen)) return;
                if (preferencesRef.current.libraryPaths.some((path) => path.toLowerCase() === chosen.toLowerCase())) {
                  setNotice("That library folder is already added.");
                  return;
                }
                const nextPaths = [...preferencesRef.current.libraryPaths, chosen];
                updatePreferences((old) => ({ ...old, libraryPaths: nextPaths }));
                await readLibrary();
              } catch (error) {
                setNotice(`Could not add library folder: ${String(error)}`);
              }
            }}
          >
            Add library folder
          </button>
        </div>
      </dialog>
      {intro && (
        <div className="intro" ref={introRef} aria-label="Nyx is starting">
          <div className="intro-ambient" aria-hidden="true" />
          <div className="intro-content">
            <NyxMark className="intro-mark" />
            <h1 className="intro-word" aria-label="Nyx">
              <span className="intro-letter">N</span>
              <span className="intro-letter">Y</span>
              <span className="intro-letter">X</span>
            </h1>
            <p className="intro-tag">Game launcher</p>
            <div className="intro-progress" aria-hidden="true">
              <i />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
