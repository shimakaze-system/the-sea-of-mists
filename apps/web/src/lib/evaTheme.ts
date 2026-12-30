export type EvaTheme = "original" | "modern" | "mono";

export const EVA_THEME_STORAGE_KEY = "som_eva_theme";

export const EVA_THEMES: readonly { id: EvaTheme; shortLabel: string }[] = [
  { id: "original", shortLabel: "ORIG" },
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
}

export const EVA_CANVAS_SKINS: Record<EvaTheme, EvaCanvasSkin> = {
  original: {
    seaDay: "#090709",
    seaTwilight: "#0e0910",
    seaNight: "#050406",
    seaFog: "#171315",
    cellEven: "rgba(240, 135, 36, 0.045)",
    cellOdd: "rgba(12, 8, 9, 0.55)",
    shelfFill: "rgba(94, 227, 155, 0.14)",
    gridStroke: "rgba(240, 135, 36, 0.24)",
    axisText: "rgba(240, 135, 36, 0.74)",
    accent: "#f08724",
    accentBright: "#ffb35c",
    mint: "#5ee39b",
    alert: "#e31c18",
    blue: "#4c96ff",
    ink: "#f4e8dc",
    panelBg: "rgba(8, 5, 6, 0.92)",
    minimapDay: "#0a0708",
    minimapNight: "#050304",
  },
  modern: {
    seaDay: "#09090b",
    seaTwilight: "#0d0c12",
    seaNight: "#050507",
    seaFog: "#16161a",
    cellEven: "rgba(255, 255, 255, 0.025)",
    cellOdd: "rgba(12, 12, 15, 0.55)",
    shelfFill: "rgba(90, 105, 196, 0.16)",
    gridStroke: "rgba(255, 255, 255, 0.12)",
    axisText: "rgba(213, 180, 101, 0.78)",
    accent: "#d5b465",
    accentBright: "#ebd28e",
    mint: "#5ee39b",
    alert: "#e0361c",
    blue: "#5a69c4",
    ink: "#fafafa",
    panelBg: "rgba(15, 15, 18, 0.92)",
    minimapDay: "#0c0c0f",
    minimapNight: "#060608",
  },
  mono: {
    seaDay: "#080808",
    seaTwilight: "#0b0b0b",
    seaNight: "#040404",
    seaFog: "#161616",
    cellEven: "rgba(255, 255, 255, 0.03)",
    cellOdd: "rgba(10, 10, 10, 0.6)",
    shelfFill: "rgba(255, 255, 255, 0.09)",
    gridStroke: "rgba(255, 255, 255, 0.15)",
    axisText: "rgba(228, 228, 231, 0.72)",
    accent: "#e4e4e7",
    accentBright: "#ffffff",
    mint: "#d4d4d8",
    alert: "#ffffff",
    blue: "#a1a1aa",
    ink: "#fafafa",
    panelBg: "rgba(12, 12, 12, 0.94)",
    minimapDay: "#0a0a0a",
    minimapNight: "#050505",
  },
};

export function isValidEvaTheme(value: unknown): value is EvaTheme {
  return value === "original" || value === "modern" || value === "mono";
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
  return "original";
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
