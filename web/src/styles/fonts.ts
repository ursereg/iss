// Bundled IBM Plex fonts (design 2.3, Decision 20): latin + latin-ext, woff2 only,
// served from our own origin through Vite's asset pipeline. Fontsource's per-subset
// CSS files carry no unicode-range, so importing latin and latin-ext side by side
// would let the later file shadow the earlier for every character; the faces are
// declared here with the ranges from Fontsource's full CSS instead.
import sans400 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-400-normal.woff2?url";
import sans500 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-500-normal.woff2?url";
import sans600 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-600-normal.woff2?url";
import sansExt400 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-ext-400-normal.woff2?url";
import sansExt500 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-ext-500-normal.woff2?url";
import sansExt600 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-ext-600-normal.woff2?url";
import mono400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?url";
import monoExt400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-400-normal.woff2?url";

const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

const SANS = "IBM Plex Sans Condensed";
const MONO = "IBM Plex Mono";

const faces: [family: string, weight: number, url: string, range: string][] = [
  [SANS, 400, sansExt400, LATIN_EXT],
  [SANS, 400, sans400, LATIN],
  [SANS, 500, sansExt500, LATIN_EXT],
  [SANS, 500, sans500, LATIN],
  [SANS, 600, sansExt600, LATIN_EXT],
  [SANS, 600, sans600, LATIN],
  [MONO, 400, monoExt400, LATIN_EXT],
  [MONO, 400, mono400, LATIN],
];

const style = document.createElement("style");
style.dataset.fonts = "plex";
style.textContent = faces
  .map(
    ([family, weight, url, range]) =>
      `@font-face{font-family:"${family}";font-style:normal;font-display:swap;font-weight:${weight};` +
      `src:url("${url}") format("woff2");unicode-range:${range};}`,
  )
  .join("\n");
document.head.appendChild(style);
