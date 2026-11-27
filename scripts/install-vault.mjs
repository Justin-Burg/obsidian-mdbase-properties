// Copies the built plugin into a vault's plugin folder.
// Usage: node scripts/install-vault.mjs [vault path]   (default: ../notes)
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const vault = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "..", "notes"));
if (!existsSync(join(vault, ".obsidian"))) {
  console.error(`No .obsidian folder in ${vault}`);
  process.exit(1);
}
const target = join(vault, ".obsidian", "plugins", "mdbase-properties");
mkdirSync(target, { recursive: true });
for (const file of ["main.js", "manifest.json", "styles.css"]) {
  copyFileSync(join(import.meta.dirname, "..", file), join(target, file));
}
console.log(`Installed into ${target}`);
