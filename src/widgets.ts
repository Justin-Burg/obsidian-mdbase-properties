// Replaces Obsidian's property inputs for fields that an mdbase type constrains.
//
// Obsidian has no public API for this. The inputs live in
// `app.metadataTypeManager.registeredTypeWidgets`, one entry per property type, each with a
// `render(containerEl, value, ctx)` function; `ctx` carries `key`, `sourcePath`, `onChange` and
// `blur`. All of that is internal and may change with an Obsidian update, so every use is
// guarded: when something is not as expected, the original input is shown unchanged.

import { type App, Keymap, Notice, type TFile } from "obsidian";
import { coerce, describeNumeric, describeSpec, type FieldSpec, isEmptyValue, type LinkSpec, validate } from "./schema.ts";
import { parseWikilink } from "./links.ts";
import { NoteSuggest, ValueSuggest } from "./suggest.ts";

interface WidgetContext {
  app: App;
  key: string;
  sourcePath: string;
  onChange: (value: unknown) => void;
  blur: () => void;
}

type Render = (el: HTMLElement, value: unknown, ctx: WidgetContext) => any;

/** What the widgets need from the plugin. */
export interface WidgetHost {
  app: App;
  blockInvalid(): boolean;
  specFor(sourcePath: string, key: string): FieldSpec | undefined;
  notesOfTypes(typeNames: string[]): TFile[];
  checkLink(link: LinkSpec, value: string, sourcePath: string): string | null;
  /** The description of a property in the note's type. */
  describe(sourcePath: string, key: string): string | undefined;
  /** The readable name of a note (its type's name field), when it has one. */
  displayName(file: TFile): string | undefined;
}

/** Obsidian's own component classes, taken from a throwaway render because they are not exported. */
interface Internals {
  Base: new (el: HTMLElement) => any;
  Text: new (ctx: WidgetContext, el: HTMLElement) => any;
  Multiselect: new (el: HTMLElement) => any;
}

const PATCHED = ["text", "number", "multitext"] as const;
const INVALID_CLASS = "mdbase-properties-invalid";
/** Marks a property name whose tooltip is ours, so it can be taken away again. */
const TIP_ATTR = "data-mdbase-properties-tip";

function toList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined);
  return isEmptyValue(value) ? [] : [value];
}

function typeLabel(link: LinkSpec): string {
  return link.targetTypes.join(" or ");
}

export class WidgetPatcher {
  private active = false;
  private internals: Internals | null = null;
  private readonly restore: Array<() => void> = [];
  private lastNotice = { text: "", at: 0 };

  constructor(private readonly host: WidgetHost) {}

  install(): void {
    const widgets = this.widgets();
    if (!widgets) {
      console.warn("mdbase Properties: Obsidian's property widget registry was not found; inputs stay unchanged.");
      return;
    }
    this.internals = this.probe(widgets);
    this.active = true;
    // Every other input (date, checkbox, tags, ...) keeps Obsidian's behaviour and only gets the
    // description of its field as a tooltip on the property name.
    for (const [name, widget] of Object.entries(widgets)) {
      if ((PATCHED as readonly string[]).includes(name) || typeof widget?.render !== "function") continue;
      const original: Render = widget.render;
      const patched: Render = (el, value, ctx) => {
        if (this.active) {
          try {
            this.describeKey(el, undefined, ctx);
          } catch (error) {
            console.warn("mdbase Properties: could not set a property tooltip", error);
          }
        }
        return original(el, value, ctx);
      };
      widget.render = patched;
      this.restore.push(() => {
        if (widget.render === patched) widget.render = original;
      });
    }
    for (const name of PATCHED) {
      const widget = widgets[name];
      if (!widget || typeof widget.render !== "function") continue;
      const original: Render = widget.render;
      const patched: Render = (el, value, ctx) => {
        if (!this.active) return original(el, value, ctx);
        try {
          return this.render(name, original, el, value, ctx);
        } catch (error) {
          console.error(`mdbase Properties: ${name} input failed, showing Obsidian's own`, error);
          el.empty();
          return original(el, value, ctx);
        }
      };
      widget.render = patched;
      // Another plugin may have wrapped the function after us; then our wrapper stays in the
      // chain and only passes through (`active` is false).
      this.restore.push(() => {
        if (widget.render === patched) widget.render = original;
      });
    }
  }

  uninstall(): void {
    this.active = false;
    for (const undo of this.restore.splice(0)) undo();
  }

  /** Whether enum and link fields get their own input, or only validation of Obsidian's. */
  get fullSupport(): boolean {
    return this.internals !== null;
  }

  private widgets(): Record<string, { render: Render }> | undefined {
    return (this.host.app as any).metadataTypeManager?.registeredTypeWidgets;
  }

  private probe(widgets: Record<string, { render: Render }>): Internals | null {
    // The components need a parent in the document, so the scratch element is attached and hidden.
    const scratch = document.body.createDiv({ attr: { style: "display: none" } });
    try {
      const ctx: WidgetContext = { app: this.host.app, key: "", sourcePath: "", onChange: () => {}, blur: () => {} };
      const text = widgets.text.render(scratch.createDiv(), "", ctx);
      const multi = widgets.multitext.render(scratch.createDiv(), [], ctx);
      const Multiselect = multi?.multiselect?.constructor;
      const usable =
        typeof text?.commit === "function" &&
        typeof text?.setValue === "function" &&
        text?.inputEl instanceof HTMLElement &&
        ["setOptionRenderer", "setValues", "allowCreatingOptions", "setupInputEl", "onChange", "addElement", "setInputText"].every(
          (method) => typeof Multiselect?.prototype?.[method] === "function",
        );
      if (!usable) return null;
      return { Base: Object.getPrototypeOf(multi.constructor), Text: text.constructor, Multiselect };
    } catch (error) {
      console.warn("mdbase Properties: could not read Obsidian's input classes; only validation is active.", error);
      return null;
    } finally {
      scratch.remove();
    }
  }

  private notify(key: string, error: string, saved: boolean): void {
    const text = `${key}: ${error}${saved ? "" : " (not saved)"}`;
    // One edit can reach the check several times (Enter, then blur).
    const now = Date.now();
    if (text === this.lastNotice.text && now - this.lastNotice.at < 1500) return;
    this.lastNotice = { text, at: now };
    new Notice(text);
  }

  /** Turns typed text into the value to store, e.g. a bare note name into a link. */
  private normalize(spec: FieldSpec, raw: unknown, sourcePath: string): unknown {
    const value = coerce(spec, raw);
    if (spec.link && typeof value === "string" && value.trim() !== "" && !parseWikilink(value)) {
      const name = value.trim().toLowerCase();
      const hits = this.host.notesOfTypes(spec.link.targetTypes).filter((f) => f.basename.toLowerCase() === name);
      if (hits.length === 1) return `[[${this.host.app.metadataCache.fileToLinktext(hits[0], sourcePath)}]]`;
    }
    return value;
  }

  /** Outlines the value element when the value breaks a rule, with the reason as its tooltip. */
  private mark(el: HTMLElement, error: string | null): void {
    el.toggleClass(INVALID_CLASS, error !== null);
    if (error) el.setAttribute("aria-label", error);
    else if (el.hasAttribute("aria-label")) el.removeAttribute("aria-label");
  }

  /**
   * Puts the type's description of the field, and what it accepts, on the property name as a
   * tooltip. `el` is the value element; the name is its sibling in the same row.
   */
  private describeKey(el: HTMLElement, spec: FieldSpec | undefined, ctx: WidgetContext): void {
    const keyEl = el.parentElement?.querySelector<HTMLElement>(":scope > .metadata-property-key");
    if (!keyEl) return;
    const description = ctx?.sourcePath ? this.host.describe(ctx.sourcePath, ctx.key) : undefined;
    const text = [description, spec ? describeSpec(spec) : undefined].filter(Boolean).join("\n\n");
    if (text) {
      keyEl.setAttribute("aria-label", text);
      keyEl.setAttribute(TIP_ATTR, "");
      keyEl.setAttribute("data-tooltip-position", "left");
    } else if (keyEl.hasAttribute(TIP_ATTR)) {
      // The row is reused, so a tooltip from another note's type must go.
      keyEl.removeAttribute("aria-label");
      keyEl.removeAttribute(TIP_ATTR);
      keyEl.removeAttribute("data-tooltip-position");
    }
  }

  private check(spec: FieldSpec, value: unknown, sourcePath: string): string | null {
    return validate(spec, value, (link, v) => this.host.checkLink(link, v, sourcePath));
  }

  private render(name: (typeof PATCHED)[number], original: Render, el: HTMLElement, value: unknown, ctx: WidgetContext): any {
    // Without a source path (filter inputs of a base, for example) there is no note to take a type from.
    const spec = ctx?.sourcePath ? this.host.specFor(ctx.sourcePath, ctx.key) : undefined;
    // The value element is reused between renders, so a mark from an earlier type must go.
    if (el.hasClass(INVALID_CLASS)) this.mark(el, null);
    try {
      this.describeKey(el, spec, ctx);
    } catch (error) {
      console.warn("mdbase Properties: could not set a property tooltip", error);
    }
    if (!spec) return original(el, value, ctx);
    this.mark(el, this.check(spec, value, ctx.sourcePath));

    if (name === "multitext") {
      const items = spec.items;
      if (!items) return original(el, value, ctx);
      // Either way the mark follows the list as it is saved.
      const marking: WidgetContext = {
        ...ctx,
        onChange: (next) => {
          this.mark(el, this.check(spec, next, ctx.sourcePath));
          ctx.onChange(next);
        },
      };
      if (this.internals && (items.enumValues || items.link)) return this.renderList(el, value, marking, items);
      return original(el, value, this.guardList(marking, items, value));
    }

    if (spec.items) return original(el, value, ctx);
    const guard = this.guard(ctx, spec, value, el);
    let component: any;
    if (name === "text" && this.internals && (spec.enumValues || spec.link)) {
      component = this.renderPicker(el, value, guard.ctx, spec);
    } else {
      component = original(el, value, guard.ctx);
      if (name === "number" && spec.numeric) this.limitNumberInput(component, spec);
    }
    guard.component = component;
    return component;
  }

  /**
   * Wraps `onChange` of a single-value input: the value is normalized and checked before it
   * reaches the file. A blocked value is replaced in the input by the last saved one.
   */
  private guard(ctx: WidgetContext, spec: FieldSpec, initial: unknown, el: HTMLElement) {
    const state: { ctx: WidgetContext; component: any } = { ctx, component: null };
    let saved = initial;

    const onChange = (raw: unknown) => {
      // The text input commits on every blur, also when nothing was typed. An unchanged value
      // is passed on without a check, so an old invalid value does not raise a notice each time.
      if (raw === saved || (isEmptyValue(raw) && isEmptyValue(saved))) return ctx.onChange(raw);
      const value = this.normalize(spec, raw, ctx.sourcePath);
      const error = this.check(spec, value, ctx.sourcePath);
      if (error) {
        const block = this.host.blockInvalid();
        this.notify(ctx.key, error, !block);
        if (block) {
          // The input sets its own display right after this call returns, so restore afterwards.
          const keep = saved;
          queueMicrotask(() => state.component?.setValue?.(keep ?? null));
          return;
        }
      }
      this.mark(el, error);
      saved = value;
      ctx.onChange(value);
      // Show the normalized form (a link instead of the typed name).
      if (value !== raw) queueMicrotask(() => state.component?.setValue?.(value));
    };
    state.ctx = { ...ctx, onChange };
    return state;
  }

  /** For Obsidian's own list input: blocks a change that adds an item the type does not allow. */
  private guardList(ctx: WidgetContext, items: FieldSpec, initial: unknown): WidgetContext {
    let saved = toList(initial);
    const onChange = (raw: unknown) => {
      const next = toList(raw).map((item) => (saved.includes(item) ? item : this.normalize(items, item, ctx.sourcePath)));
      // Items that were already there are not checked: removing one must always be possible.
      for (const item of next) {
        if (saved.includes(item)) continue;
        const error = this.check(items, item, ctx.sourcePath);
        if (!error) continue;
        const block = this.host.blockInvalid();
        this.notify(ctx.key, `${String(item)}: ${error}`, !block);
        if (block) return;
      }
      saved = next;
      ctx.onChange(next);
    };
    return { ...ctx, onChange };
  }

  private limitNumberInput(component: any, spec: FieldSpec): void {
    const input = component?.inputEl;
    const n = spec.numeric;
    if (!(input instanceof HTMLInputElement) || !n) return;
    // The number input refuses a value its own validity check rejects, so min, max and step
    // are enough for the common cases. Exclusive bounds are caught by the guard.
    if (n.min !== undefined) input.min = String(n.min);
    if (n.max !== undefined) input.max = String(n.max);
    if (n.multipleOf !== undefined) input.step = String(n.multipleOf);
    else if (n.integer) input.step = "1";
    const hint = describeNumeric(n);
    if (hint) input.placeholder = hint;
  }

  /** A text input whose suggestions are the enum values or the notes of the target type. */
  private renderPicker(el: HTMLElement, value: unknown, ctx: WidgetContext, spec: FieldSpec): any {
    const component = new this.internals!.Text(ctx, el);
    component.setValue(isEmptyValue(value) ? "" : String(value));
    const current = () => String(component.value ?? "");
    const pick = (text: string) => {
      component.commit(text);
      ctx.blur();
    };
    if (spec.enumValues) {
      new ValueSuggest(this.host.app, component.inputEl, spec.enumValues.map(String), current, pick);
    } else if (spec.link) {
      const link = spec.link;
      const label = (file: TFile) => this.host.displayName(file);
      new NoteSuggest(this.host.app, component.inputEl, () => this.host.notesOfTypes(link.targetTypes), ctx.sourcePath, current, pick, label);
      component.inputEl.setAttribute("placeholder", `Link to a ${typeLabel(link)} note`);
    }
    return component;
  }

  /** A list input (pills) whose suggestions and accepted items follow the item constraints. */
  private renderList(el: HTMLElement, value: unknown, ctx: WidgetContext, items: FieldSpec): any {
    const { Base, Multiselect } = this.internals!;
    const host = this.host;
    const patcher = this;

    class ListInput extends Base {
      type = "multitext";
      hoverPopover = null;
      valueSet: Set<unknown>;
      multiselect: any;

      constructor() {
        super(el);
        const values = toList(value);
        this.valueSet = new Set(values);

        const attachSuggest = (inputEl: HTMLDivElement, add: (text: string, fromSuggestion?: boolean) => void) => {
          const pick = (text: string) => add(text, true);
          const suggest = items.enumValues
            ? new ValueSuggest(host.app, inputEl, items.enumValues.map(String), () => "", pick)
            : new NoteSuggest(
                host.app,
                inputEl,
                () => host.notesOfTypes(items.link!.targetTypes),
                ctx.sourcePath,
                () => "",
                pick,
                (file) => host.displayName(file),
              );
          suggest.exclude = () => new Set([...this.valueSet].map(String));
        };

        const select = (this.multiselect = new Multiselect(el)
          .setOptionRenderer((item: unknown, parts: { el: HTMLElement }) => patcher.renderPill(String(item), parts.el, ctx))
          .setValues(values)
          // Called for every item the user adds or edits; returning nothing refuses it.
          .allowCreatingOptions((text: string) => {
            const item = patcher.normalize(items, text, ctx.sourcePath);
            const error = patcher.check(items, item, ctx.sourcePath);
            if (error) {
              const block = host.blockInvalid();
              patcher.notify(ctx.key, error, !block);
              if (block) return null;
            }
            return item;
          })
          .setupInputEl(attachSuggest)
          .onChange((next: unknown[]) => {
            this.valueSet = new Set(next);
            ctx.onChange(next.slice());
          }));

        select.inputEl.addEventListener("keydown", (evt: KeyboardEvent) => {
          if (!evt.isComposing && evt.key === "Escape") {
            evt.preventDefault();
            ctx.blur();
          }
        });
        attachSuggest(select.inputEl, (text) => {
          if (select.addElement(text)) select.setInputText("");
        });
        if (items.link) select.inputEl.setAttribute("placeholder", `Link to a ${typeLabel(items.link)} note`);
      }

      onFocus(): void {
        this.multiselect.inputEl.focus();
      }

      setValue(next: unknown): void {
        const list = toList(next);
        this.valueSet = new Set(list);
        this.multiselect.setValues(list);
      }
    }

    return new ListInput();
  }

  /** Shows a list item, a link as a clickable note name like Obsidian's own list input does. */
  private renderPill(item: string, el: HTMLElement, ctx: WidgetContext): void {
    const link = parseWikilink(item);
    if (!link) {
      el.setText(item);
      return;
    }
    const app = this.host.app;
    el.setText(link.alias || link.target);
    el.addClass("internal-link");
    el.dataset.href = link.target;
    const target = app.metadataCache.getFirstLinkpathDest(link.target, ctx.sourcePath);
    if (!target) el.addClass("is-unresolved");
    // A pill shows the file name ("PR-2249"); the readable name says what it is.
    const name = target ? this.host.displayName(target) : undefined;
    if (name && name !== target!.basename && !link.alias) el.setAttribute("aria-label", name);
    el.addEventListener("click", (evt) => {
      evt.preventDefault();
      void app.workspace.openLinkText(link.target, ctx.sourcePath, Keymap.isModEvent(evt));
    });
  }
}
