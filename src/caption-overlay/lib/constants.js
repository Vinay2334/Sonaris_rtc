// Shared constants for the caption overlay (classic script, no imports/exports).
(function () {
  const NS = (window.SonarisOverlay = window.SonarisOverlay || {});
  NS.constants = {
  CONTAINER_ID: "__sonaris-caption-container",
  MAX_LINES: 2,

  LANGUAGES: [
    ["en", "English"],
    ["es", "Spanish"],
    ["fr", "French"],
    ["de", "German"],
    ["it", "Italian"],
    ["pt", "Portuguese"],
    ["nl", "Dutch"],
    ["pl", "Polish"],
    ["ru", "Russian"],
    ["uk", "Ukrainian"],
    ["ar", "Arabic"],
    ["tr", "Turkish"],
    ["zh", "Chinese (Mandarin)"],
    ["ja", "Japanese"],
    ["ko", "Korean"],
    ["hi", "Hindi"],
    ["bn", "Bengali"],
    ["ta", "Tamil"],
    ["te", "Telugu"],
    ["mr", "Marathi"],
    ["ur", "Urdu"],
    ["fa", "Persian"],
  ],

  MODES: [
    ["translation", "Translation"],
    ["transcription", "Transcription"],
  ],

  MODEL_TIERS: [
    ["base", "Base"],
    ["pro", "Pro"],
  ],

  CONNECT_WATCHDOG_MS: 20000,

  SUPPORT_EMAIL: "support@sonaris.cc",

  // Distinct badge color per language code, shared by the overlay
  // language dropdown and the sidebar translate select so a language
  // looks the same everywhere. White text sits on every swatch.
  LANG_COLORS: {
    en: "#2563eb", es: "#f97316", fr: "#7c3aed", de: "#ca8a04",
    it: "#059669", pt: "#16a34a", nl: "#db2777", pl: "#dc2626",
    ru: "#1e40af", uk: "#0284c7", ar: "#9333ea", tr: "#e11d48",
    zh: "#b91c1c", ja: "#6d28d9", ko: "#0d9488", hi: "#c2410c",
    bn: "#15803d", ta: "#be185d", te: "#0369a1", mr: "#a21caf",
    ur: "#047857", fa: "#b45309",
  },
  };

  // Stable color for a language badge; unknown codes fall back to a
  // hash over the palette so every code still gets a swatch.
  NS.langBadgeColor = function(code) {
    const key = String(code || "").toLowerCase();
    if (NS.constants.LANG_COLORS[key]) return NS.constants.LANG_COLORS[key];
    const palette = Object.values(NS.constants.LANG_COLORS);
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  };
})();
