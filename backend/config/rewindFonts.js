import { fileURLToPath } from "node:url";

// Set this before image rendering so sharp's SVG renderer can find the bundled
// font even on hosts with no system fonts installed.
process.env.FONTCONFIG_FILE = fileURLToPath(new URL("../assets/rewind-fonts/fonts.conf", import.meta.url));
