// The rule editor: a form for the rule of one property, written into the mdbase type file, and
// the entry "Edit mdbase rules" in the menu of a property.

import { type App, debounce, FuzzySuggestModal, Menu, Modal, Notice, Setting } from "obsidian";
import { readField, type Rule, writeField } from "./typefile.ts";

export type RuleKind = Rule["kind"];

/** What the rule editor needs from the plugin. */
export interface RulesHost {
  app: App;
  /** The types of a note that have a type file, in matching order. */
  typesFor(sourcePath: string): Array<{ name: string; file: string }>;
  typeNames(): string[];
  readTypeFile(file: string): Promise<string>;
  /** Writes the type file, unless it changed since `expected` was read. */
  writeTypeFile(file: string, expected: string, content: string): Promise<void>;
  /** How many notes of the type hold a value that the changed type file would not allow. */
  countBreaking(typeName: string, field: string, changedSource: string): { total: number; breaking: number };
  /** The kind of input Obsidian uses for the property, as far as the editor has rules for it. */
  propertyKind(key: string, sourcePath: string): RuleKind | undefined;
}

interface FormState {
  min: string;
  max: string;
  step: string;
  integer: boolean;
  values: string;
  linkType: string;
}

function parseNumber(text: string, label: string): number | undefined {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return undefined;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) throw new Error(`${label} is not a number`);
  return n;
}

/** Builds the rule from what the form holds. Throws with a message for the user. */
export function ruleFromForm(kind: RuleKind, form: FormState): Rule {
  if (kind === "number") {
    const min = parseNumber(form.min, "Minimum");
    const max = parseNumber(form.max, "Maximum");
    const step = parseNumber(form.step, "Step");
    if (min !== undefined && max !== undefined && min > max) throw new Error("Minimum is greater than the maximum");
    if (step !== undefined && step <= 0) throw new Error("Step must be greater than 0");
    const values = form.values
      .split(/[\n,;]/)
      .map((v) => v.trim())
      .filter((v) => v !== "")
      .map((v) => parseNumber(v, `"${v}"`)!);
    return { kind, integer: form.integer, min, max, step, values: [...new Set(values)] };
  }
  const values = form.values
    .split("\n")
    .map((v) => v.trim())
    .filter((v) => v !== "");
  return { kind, values: [...new Set(values)], linkType: form.linkType || undefined };
}

export class RulesModal extends Modal {
  private typeFile = "";
  private typeName = "";
  private source = "";
  private kind: RuleKind | undefined;
  private form: FormState = { min: "", max: "", step: "", integer: false, values: "", linkType: "" };
  private impactEl: HTMLElement | null = null;

  constructor(
    private readonly host: RulesHost,
    private readonly sourcePath: string,
    private readonly field: string,
  ) {
    super(host.app);
  }

  async onOpen(): Promise<void> {
    this.setTitle(`Rules for "${this.field}"`);
    const types = this.host.typesFor(this.sourcePath);
    if (types.length === 0) {
      this.message("This note has no mdbase type, so there is no type file to put a rule in. Create a type whose match rule fits the note first.");
      return;
    }
    // With several types, the one that already names the field is the one to edit.
    let chosen = types[0];
    for (const type of types) {
      try {
        if (readField(await this.host.readTypeFile(type.file), this.field).rule.kind) {
          chosen = type;
          break;
        }
      } catch {
        // An unreadable type file is reported when it is the one chosen.
      }
    }
    await this.load(chosen, types);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private message(text: string): void {
    this.contentEl.empty();
    this.contentEl.createEl("p", { text });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Close").onClick(() => this.close()));
  }

  private async load(type: { name: string; file: string }, types: Array<{ name: string; file: string }>): Promise<void> {
    this.typeFile = type.file;
    this.typeName = type.name;
    let info;
    try {
      this.source = await this.host.readTypeFile(type.file);
      info = readField(this.source, this.field);
    } catch (error) {
      this.message(`${type.file} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const { contentEl } = this;
    contentEl.empty();

    const typeSetting = new Setting(contentEl).setName("Type").setDesc(type.file);
    if (types.length > 1) {
      typeSetting.addDropdown((d) => {
        for (const t of types) d.addOption(t.file, t.name);
        d.setValue(type.file).onChange((file) => void this.load(types.find((t) => t.file === file)!, types));
      });
    } else {
      typeSetting.controlEl.setText(type.name);
    }

    if (info.managed) {
      contentEl.createEl("p", { text: "TaskNotes manages this field. Its rule is part of the TaskNotes setup and is not changed here." });
      new Setting(contentEl).addButton((b) => b.setButtonText("Close").onClick(() => this.close()));
      return;
    }
    if (info.complex) {
      contentEl.createEl("p", { text: "The type describes this field in a way this form cannot show (a union or a reference). Edit the type file by hand." });
      new Setting(contentEl).addButton((b) => b.setButtonText("Close").onClick(() => this.close()));
      return;
    }
    this.kind = info.rule.kind ?? this.host.propertyKind(this.field, this.sourcePath);
    if (!this.kind) {
      contentEl.createEl("p", { text: "Rules can be set for number, text and list properties. This property has another type (date, checkbox, ...)." });
      new Setting(contentEl).addButton((b) => b.setButtonText("Close").onClick(() => this.close()));
      return;
    }

    const rule = info.rule;
    this.form = {
      min: rule.min === undefined ? "" : String(rule.min),
      max: rule.max === undefined ? "" : String(rule.max),
      step: rule.step === undefined ? "" : String(rule.step),
      integer: rule.integer ?? false,
      values: (rule.values ?? []).join(this.kind === "number" ? ", " : "\n"),
      linkType: rule.linkType ?? "",
    };
    const changed = debounce(() => this.showImpact(), 300, true);
    const text = (name: string, desc: string, key: "min" | "max" | "step") =>
      new Setting(contentEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) => {
          t.inputEl.inputMode = "decimal";
          t.setValue(this.form[key]).onChange((v) => {
            this.form[key] = v;
            changed();
          });
        });

    if (this.kind === "number") {
      text("Minimum", "Smallest allowed number. Empty: no limit.", "min");
      text("Maximum", "Largest allowed number. Empty: no limit.", "max");
      text("Step", "The number must be a multiple of this, for example 0.5. Empty: any.", "step");
      new Setting(contentEl).setName("Whole numbers only").addToggle((t) =>
        t.setValue(this.form.integer).onChange((v) => {
          this.form.integer = v;
          changed();
        }),
      );
      new Setting(contentEl)
        .setName("Allowed numbers")
        .setDesc("Only these numbers, separated by commas. Empty: every number within the limits.")
        .addText((t) =>
          t.setValue(this.form.values).onChange((v) => {
            this.form.values = v;
            changed();
          }),
        );
    } else {
      const list = this.kind === "list";
      new Setting(contentEl)
        .setName(list ? "Allowed items" : "Allowed values")
        .setDesc(`One per line. Empty: any ${list ? "item" : "text"}.`)
        .addTextArea((t) => {
          t.inputEl.rows = 6;
          t.setValue(this.form.values).onChange((v) => {
            this.form.values = v;
            changed();
          });
        });
      new Setting(contentEl)
        .setName("Link to notes of type")
        .setDesc(`${list ? "Each item" : "The value"} must be a link to a note of this type.`)
        .addDropdown((d) => {
          d.addOption("", "Not a link field");
          for (const name of this.host.typeNames()) d.addOption(name, name);
          // The type file may name the type in another letter case than the registry.
          const current = this.host.typeNames().find((n) => n === this.form.linkType.toLowerCase()) ?? "";
          this.form.linkType = current;
          d.setValue(current).onChange((v) => {
            this.form.linkType = v;
            changed();
          });
        });
    }

    this.impactEl = contentEl.createEl("p", { cls: "mdbase-properties-impact" });
    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText("Save")
          .setCta()
          .onClick(() => void this.save()),
      );
    this.showImpact();
  }

  /** The type file with the form's rule, or the reason there is none. */
  private preview(): { source: string } | { error: string } {
    try {
      return { source: writeField(this.source, this.field, ruleFromForm(this.kind!, this.form)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private showImpact(): void {
    const el = this.impactEl;
    if (!el) return;
    const preview = this.preview();
    el.removeClass("mod-warning");
    if ("error" in preview) {
      el.setText(preview.error);
      el.addClass("mod-warning");
      return;
    }
    if (preview.source === this.source) {
      el.setText("No change.");
      return;
    }
    const { total, breaking } = this.host.countBreaking(this.typeName, this.field, preview.source);
    if (breaking === 0) el.setText(`All ${total} ${this.typeName} notes fit this rule.`);
    else {
      el.setText(`${breaking} of ${total} ${this.typeName} notes hold a value this rule does not allow. They stay as they are and get marked.`);
      el.addClass("mod-warning");
    }
  }

  private async save(): Promise<void> {
    const preview = this.preview();
    if ("error" in preview) {
      new Notice(preview.error);
      return;
    }
    if (preview.source !== this.source) {
      try {
        await this.host.writeTypeFile(this.typeFile, this.source, preview.source);
      } catch (error) {
        new Notice(`The rule was not saved: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      new Notice(`Rule for "${this.field}" saved in ${this.typeFile}`);
    }
    this.close();
  }
}

/** Asks which property of the note to edit. */
export class PropertyPicker extends FuzzySuggestModal<string> {
  constructor(
    app: App,
    private readonly keys: string[],
    private readonly choose: (key: string) => void,
  ) {
    super(app);
    this.setPlaceholder("Property to set rules for");
  }

  getItems(): string[] {
    return this.keys;
  }

  getItemText(key: string): string {
    return key;
  }

  onChooseItem(key: string): void {
    this.choose(key);
  }
}

/**
 * Adds "Edit mdbase rules" to the menu a property shows on a click on its icon.
 *
 * Obsidian has no event for that menu. The row object of a property has a method
 * `showPropertyMenu(evt)` that builds a Menu and ends with `showAtMouseEvent`; this wraps the
 * method and, only while it runs, the Menu method, so the item goes into exactly that menu.
 * Internal to Obsidian (checked against 1.15.1): when the shape differs, nothing is patched and
 * the command "Edit rules of a property" remains.
 */
export class PropertyMenuPatcher {
  private undo: (() => void) | null = null;

  constructor(
    private readonly app: App,
    private readonly open: (sourcePath: string, key: string) => void,
  ) {}

  /** Patches as soon as a note with properties is open; safe to call again and again. */
  install(): void {
    if (this.undo) return;
    let row: any;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const rows = (leaf.view as any)?.metadataEditor?.rendered;
      if (!row && Array.isArray(rows) && rows.length > 0) row = rows[0];
    });
    const proto = row ? Object.getPrototypeOf(row) : null;
    if (!proto || typeof proto.showPropertyMenu !== "function") return;

    const original = proto.showPropertyMenu;
    const open = this.open;
    const patched = function (this: any, evt: MouseEvent) {
      const menuProto = Menu.prototype;
      const show = menuProto.showAtMouseEvent;
      const key: unknown = this?.entry?.key;
      const sourcePath: unknown = this?.metadataEditor?.owner?.file?.path;
      menuProto.showAtMouseEvent = function (this: Menu, e: MouseEvent) {
        menuProto.showAtMouseEvent = show;
        try {
          if (typeof key === "string" && typeof sourcePath === "string") {
            this.addItem((item) =>
              item
                .setTitle("Edit mdbase rules")
                .setIcon("lucide-ruler")
                .setSection("action")
                .onClick(() => open(sourcePath, key)),
            );
          }
        } catch (error) {
          console.warn("mdbase Properties: could not add the menu item", error);
        }
        return show.call(this, e);
      };
      try {
        return original.call(this, evt);
      } finally {
        menuProto.showAtMouseEvent = show;
      }
    };
    proto.showPropertyMenu = patched;
    this.undo = () => {
      if (proto.showPropertyMenu === patched) proto.showPropertyMenu = original;
    };
  }

  uninstall(): void {
    this.undo?.();
    this.undo = null;
  }
}
