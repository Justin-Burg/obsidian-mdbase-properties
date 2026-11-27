import { type App, debounce, getFrontMatterInfo, parseYaml, Plugin, PluginSettingTab, Setting, type TFile } from "obsidian";
import type { FieldSpec, LinkSpec } from "./schema.ts";
import { parseTypeDef, type TypeDef, TypeRegistry } from "./types.ts";
import { parseWikilink } from "./links.ts";
import { type WidgetHost, WidgetPatcher } from "./widgets.ts";

interface Settings {
  /** Refuse a value the type does not allow. Off: save it, with a notice and a marked input. */
  blockInvalid: boolean;
}

const DEFAULT_SETTINGS: Settings = { blockInvalid: true };
const CONFIG_FILE = "mdbase.yaml";

export default class MdbasePropertiesPlugin extends Plugin implements WidgetHost {
  settings: Settings = DEFAULT_SETTINGS;
  private registry = new TypeRegistry([]);
  private typesFolder = "_types";
  private patcher = new WidgetPatcher(this);
  /** Notes per link target, built on first use and dropped whenever a note or a type changes. */
  private notesByType = new Map<string, TFile[]>();

  async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<Settings> | null) };
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addCommand({
      id: "reload-types",
      name: "Reload types",
      callback: () => void this.loadTypes(),
    });

    await this.loadTypes();
    this.patcher.install();
    this.refreshOpenEditors();

    const reload = debounce(() => void this.loadTypes(), 500, true);
    const onFileEvent = (path: string) => {
      this.notesByType.clear();
      if (path === CONFIG_FILE || path.startsWith(`${this.typesFolder}/`)) reload();
    };
    this.registerEvent(this.app.vault.on("create", (f) => onFileEvent(f.path)));
    this.registerEvent(this.app.vault.on("modify", (f) => onFileEvent(f.path)));
    this.registerEvent(this.app.vault.on("delete", (f) => onFileEvent(f.path)));
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        onFileEvent(f.path);
        onFileEvent(oldPath);
      }),
    );
    // A changed `type:` moves a note from one candidate list to another.
    this.registerEvent(this.app.metadataCache.on("changed", () => this.notesByType.clear()));
  }

  onunload(): void {
    this.patcher.uninstall();
    this.refreshOpenEditors();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Reads mdbase.yaml and every type file. A vault without them simply has no types. */
  async loadTypes(): Promise<void> {
    const adapter = this.app.vault.adapter;
    let explicitKeys: string[] | undefined;
    let exclude: string[] = [];
    this.typesFolder = "_types";
    try {
      if (await adapter.exists(CONFIG_FILE)) {
        const config = parseYaml(await adapter.read(CONFIG_FILE)) as { settings?: Record<string, unknown> } | null;
        const settings = config?.settings ?? {};
        if (typeof settings.types_folder === "string") this.typesFolder = settings.types_folder.replace(/\/+$/, "");
        if (Array.isArray(settings.explicit_type_keys)) {
          explicitKeys = settings.explicit_type_keys.filter((k): k is string => typeof k === "string");
        }
        if (Array.isArray(settings.exclude)) exclude = settings.exclude.filter((e): e is string => typeof e === "string");
      }
    } catch (error) {
      console.warn(`mdbase Properties: could not read ${CONFIG_FILE}`, error);
    }

    const types: TypeDef[] = [];
    for (const path of await this.listTypeFiles(this.typesFolder)) {
      try {
        const content = await adapter.read(path);
        const info = getFrontMatterInfo(content);
        if (!info.exists) continue;
        const type = parseTypeDef(parseYaml(info.frontmatter));
        if (type) types.push(type);
      } catch (error) {
        console.warn(`mdbase Properties: could not read type file ${path}`, error);
      }
    }
    this.registry = new TypeRegistry(types, explicitKeys, exclude);
    this.notesByType.clear();
    this.refreshOpenEditors();
  }

  private async listTypeFiles(folder: string): Promise<string[]> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(folder))) return [];
    const listing = await adapter.list(folder);
    const nested = await Promise.all(listing.folders.map((f) => this.listTypeFiles(f)));
    return [...listing.files.filter((f) => f.endsWith(".md")), ...nested.flat()];
  }

  private frontmatter(path: string): Record<string, unknown> | undefined {
    return this.app.metadataCache.getCache(path)?.frontmatter;
  }

  /** Draws the properties of open notes again, so a change of types or settings shows at once. */
  private refreshOpenEditors(): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      // Internal: the properties block of a note view keeps one row object per property, and
      // `renderProperty(entry, true)` redraws a row even when its value did not change.
      const rows = (leaf.view as any)?.metadataEditor?.rendered;
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        try {
          if (row?.entry?.key && typeof row.renderProperty === "function") row.renderProperty(row.entry, true);
        } catch (error) {
          console.warn("mdbase Properties: could not redraw a property", error);
        }
      }
    });
  }

  // WidgetHost

  blockInvalid(): boolean {
    return this.settings.blockInvalid;
  }

  specFor(sourcePath: string, key: string): FieldSpec | undefined {
    if (this.registry.size === 0) return undefined;
    return this.registry.fieldSpec(sourcePath, this.frontmatter(sourcePath), key);
  }

  notesOfTypes(typeNames: string[]): TFile[] {
    const cacheKey = typeNames.join("|");
    let notes = this.notesByType.get(cacheKey);
    if (!notes) {
      notes = this.app.vault
        .getMarkdownFiles()
        .filter((file) => this.registry.hasType(file.path, this.frontmatter(file.path), typeNames));
      this.notesByType.set(cacheKey, notes);
    }
    return notes.slice();
  }

  describe(sourcePath: string, key: string): string | undefined {
    if (this.registry.size === 0) return undefined;
    return this.registry.fieldDescription(sourcePath, this.frontmatter(sourcePath), key);
  }

  displayName(file: TFile): string | undefined {
    return this.registry.displayName(file.path, this.frontmatter(file.path));
  }

  checkLink(link: LinkSpec, value: string, sourcePath: string): string | null {
    const types = link.targetTypes.join(" or ");
    const parsed = parseWikilink(value);
    if (!parsed) return `Must be a link to a ${types} note`;
    const target = this.app.metadataCache.getFirstLinkpathDest(parsed.target, sourcePath);
    if (!target) return link.mustExist ? `No note named "${parsed.target}"` : null;
    if (!this.registry.hasType(target.path, this.frontmatter(target.path), link.targetTypes)) {
      return `"${target.basename}" is not a ${types} note`;
    }
    return null;
  }
}

class SettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: MdbasePropertiesPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName("Refuse values the type does not allow")
      .setDesc(
        "On: a value outside the type's rules is not saved and the input goes back to the last value. " +
          "Off: it is saved, with a notice and a marked input. Values that are already in a note are never changed.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.blockInvalid).onChange(async (value) => {
          this.plugin.settings.blockInvalid = value;
          await this.plugin.saveSettings();
        }),
      );
  }
}
