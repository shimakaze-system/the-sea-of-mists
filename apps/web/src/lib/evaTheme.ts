export type EvaTheme = "modern" | "mono";

export const EVA_THEME_STORAGE_KEY = "som_eva_theme";

export const EVA_THEMES: readonly { id: EvaTheme; shortLabel: string }[] = [
  { id: "modern", shortLabel: "MOD" },
  { id: "mono", shortLabel: "MONO" },
] as const;

export interface EvaCanvasSkin {
  seaDay: string;
  seaTwilight: string;
  seaNight: string;
  seaFog: string;
  cellEven: string;
  cellOdd: string;
  shelfFill: string;
  gridStroke: string;
  axisText: string;
  accent: string;
  accentBright: string;
  mint: string;
  alert: string;
  blue: string;
  ink: string;
  panelBg: string;
  minimapDay: string;
  minimapNight: string;
  isMono1Bit?: boolean;
}

export const EVA_CANVAS_SKINS: Record<EvaTheme, EvaCanvasSkin> = {
  modern: {
    seaDay: "#09090b",
    seaTwilight: "#0e0c14",
    seaNight: "#050507",
    seaFog: "#16161b",
    cellEven: "rgba(240, 135, 36, 0.04)",
    cellOdd: "rgba(14, 14, 18, 0.55)",
    shelfFill: "rgba(94, 227, 155, 0.14)",
    gridStroke: "rgba(240, 135, 36, 0.24)",
    axisText: "rgba(240, 135, 36, 0.85)",
    accent: "#f08724",
    accentBright: "#ffb35c",
    mint: "#5ee39b",
    alert: "#e0361c",
    blue: "#5a69c4",
    ink: "#fafafa",
    panelBg: "rgba(9, 9, 11, 0.94)",
    minimapDay: "#0b0b0e",
    minimapNight: "#050507",
    isMono1Bit: false,
  },
  mono: {
    seaDay: "#000000",
    seaTwilight: "#000000",
    seaNight: "#000000",
    seaFog: "#121212",
    cellEven: "rgba(255, 255, 255, 0.05)",
    cellOdd: "#000000",
    shelfFill: "rgba(255, 255, 255, 0.16)",
    gridStroke: "rgba(255, 255, 255, 0.28)",
    axisText: "#ffffff",
    accent: "#ffffff",
    accentBright: "#ffffff",
    mint: "#ffffff",
    alert: "#ff2a2a",
    blue: "#ffffff",
    ink: "#ffffff",
    panelBg: "#000000",
    minimapDay: "#000000",
    minimapNight: "#000000",
    isMono1Bit: true,
  },
};

export function isValidEvaTheme(value: unknown): value is EvaTheme {
  return value === "modern" || value === "mono";
}

export function detectEvaTheme(
  search = typeof window !== "undefined" ? window.location.search : "",
  storage?: Pick<Storage, "getItem"> | null,
): EvaTheme {
  if (search) {
    const param = new URLSearchParams(search).get("theme");
    if (isValidEvaTheme(param)) return param;
  }
  try {
    const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
    const saved = store?.getItem(EVA_THEME_STORAGE_KEY);
    if (isValidEvaTheme(saved)) return saved;
  } catch {
    // ignore storage access errors
  }
  return "modern";
}

export function persistEvaTheme(
  theme: EvaTheme,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
    store?.setItem(EVA_THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage access errors
  }
}
