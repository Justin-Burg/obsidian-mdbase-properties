import { AbstractInputSuggest, type App, prepareFuzzySearch, type TFile } from "obsidian";
import { matchRank, parseWikilink } from "./links.ts";

type Pick = (text: string, evt: MouseEvent | KeyboardEvent) => void;

/** Offers the allowed values of an enum field. */
export class ValueSuggest extends AbstractInputSuggest<string> {
  /** Values that are already in a list and should not be offered again. */
  exclude: () => Set<unknown> = () => new Set();

  constructor(
    app: App,
    inputEl: HTMLInputElement | HTMLDivElement,
    private readonly options: string[],
    /** The stored value. While the input still shows it, all options are offered. */
    private readonly current: () => string,
    private readonly pick: Pick,
  ) {
    super(app, inputEl);
    this.limit = 200;
  }

  protected getSuggestions(query: string): string[] {
    const taken = this.exclude();
    const open = this.options.filter((o) => !taken.has(o));
    const q = query.trim().toLowerCase();
    // A field that already holds a value should show the alternatives, not only itself.
    if (q === "" || q === this.current().toLowerCase()) return open;
    return open.filter((o) => o.toLowerCase().includes(q));
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }

  selectSuggestion(value: string, evt: MouseEvent | KeyboardEvent): void {
    // The input's own Enter handler would otherwise commit the typed text as well.
    evt.preventDefault();
    this.pick(value, evt);
    this.close();
  }
}

/** Offers the notes a link field may point at. */
export class NoteSuggest extends AbstractInputSuggest<TFile> {
  /** Links that are already in a list; the notes they point at are not offered again. */
  exclude: () => Set<unknown> = () => new Set();

  constructor(
    private readonly obsidian: App,
    inputEl: HTMLInputElement | HTMLDivElement,
    private readonly candidates: () => TFile[],
    private readonly sourcePath: string,
    private readonly current: () => string,
    private readonly pick: Pick,
    /** The readable name of a note (its type's name field), when it has one. */
    private readonly label: (file: TFile) => string | undefined = () => undefined,
  ) {
    super(obsidian, inputEl);
    this.limit = 100;
  }

  private linkText(file: TFile): string {
    return `[[${this.obsidian.metadataCache.fileToLinktext(file, this.sourcePath)}]]`;
  }

  protected getSuggestions(query: string): TFile[] {
    // Compared by the note a link resolves to: the same note can be written as a bare name or a path.
    const taken = new Set<string>();
    for (const value of this.exclude()) {
      const link = parseWikilink(String(value));
      const file = link && this.obsidian.metadataCache.getFirstLinkpathDest(link.target, this.sourcePath);
      if (file) taken.add(file.path);
    }
    const files = this.candidates().filter((f) => !taken.has(f.path));
    // The user may type a bare name or start a wikilink; both search the same way.
    const strip = (s: string) => s.trim().replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    const q = strip(query);
    if (q === "" || q.toLowerCase() === strip(this.current()).toLowerCase()) {
      return files.sort((a, b) => (this.label(a) ?? a.basename).localeCompare(this.label(b) ?? b.basename));
    }
    const search = prepareFuzzySearch(q);
    // Folder names only count when the query names a folder; otherwise a short query
    // fuzzy-matches the shared folder of every candidate.
    const byPath = q.includes("/");
    return files
      .map((file) => {
        const label = this.label(file);
        // A note is found by its file name or by its readable name, whichever fits better.
        const scores = (byPath ? [file.path] : [file.basename, label])
          .map((text) => (text ? search(text)?.score : undefined))
          .filter((s): s is number => s !== undefined);
        return { file, score: scores.length > 0 ? Math.max(...scores) : null, rank: matchRank(q, [file.basename, label]) };
      })
      .filter((r) => r.score !== null)
      // Exact and prefix matches first: the fuzzy score alone can put "Stefanie" above "Stefan".
      .sort((a, b) => a.rank - b.rank || b.score! - a.score! || a.file.basename.localeCompare(b.file.basename))
      .map((r) => r.file);
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.addClass("mod-complex");
    const content = el.createDiv({ cls: "suggestion-content" });
    const label = this.label(file);
    const named = label !== undefined && label !== file.basename;
    content.createDiv({ cls: "suggestion-title", text: named ? label : file.basename });
    const folder = file.parent?.path;
    const where = folder && folder !== "/" ? folder : "";
    // The link that gets inserted uses the file name, so it stays visible next to the readable name.
    const note = named ? [file.basename, where].filter(Boolean).join(" · ") : where;
    if (note) content.createDiv({ cls: "suggestion-note", text: note });
  }

  selectSuggestion(file: TFile, evt: MouseEvent | KeyboardEvent): void {
    evt.preventDefault();
    this.pick(this.linkText(file), evt);
    this.close();
  }
}
