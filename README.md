# mdbase Properties

An Obsidian plugin that makes the Properties editor follow the [mdbase](https://mdbase.dev) types of a vault. The mdbase plugin validates a note after it was saved; this one acts while a value is entered.

For a note whose type constrains a property:

- A number with `minimum`, `maximum`, `multipleOf` or type `integer` gets those limits on its input. A value outside them is not saved.
- A field with `enum` (or `const`, or a `oneOf` of constants) suggests the allowed values when its input is focused and accepts no others.
- A link field with `target_type` in `collection.links` suggests only the notes of that type. A bare note name of that type is turned into a link. A link to a note of another type is refused, and so is a link to a missing note when the rule has `validate_exists: true`.
- A list (`items` with an enum, or a `field[]` link rule) gets the same suggestions and checks per item.
- `maxLength`, `minLength` above 1 and `pattern` on a text field are checked on save.
- A note whose type names a display field (`collection.display.name_field`) is shown and found by that name in the link suggestions, next to its file name. The inserted link is unchanged (`[[PR-2249]]`); a list item shows the name as tooltip. Exact and prefix matches are listed first.
- The property name carries a tooltip with the field's `description` from the schema and a line on what the field accepts. This is the one thing added to every property type, Date and Checkbox included.

A value that is already in a note and breaks a rule is left alone and outlined in red, with the reason as tooltip. Empty values always pass, so a property can be cleared.

The setting "Refuse values the type does not allow" switches from refusing to saving with a notice.

## Setting rules from Obsidian

The menu of a property (click its icon) has "Edit mdbase rules"; the command "Edit rules of a property" does the same for the open note. The form writes the rule into the type file of the note's type, so mdbase and the inputs follow the same rule:

- Number: minimum, maximum, step, whole numbers only, or a fixed set of allowed numbers.
- Text: the allowed values, or the type a link must point at.
- List: the allowed items, or the type each link must point at.

Before saving, the form says how many notes of the type hold a value the new rule would not allow. Those notes are not changed.

Only the lines of that field are replaced in the type file; comments, order and wrapping of everything else stay as they are. A field that is new to the type allows an empty value. The form refuses fields that TaskNotes manages (its contract fields and `x-tasknotes-generator.managed_fields`) and fields whose schema is a union or a reference. A note without a type has no type file to write to; creating types is left to the mdbase plugin or a text editor.

## Install

With [BRAT](https://github.com/TfTHacker/obsidian42-brat): "Add beta plugin" and enter this repository's URL. BRAT installs the latest release and keeps it updated, on desktop and mobile.

By hand: copy `main.js`, `manifest.json` and `styles.css` from a release into `<vault>/.obsidian/plugins/mdbase-properties/` and enable the plugin.

## What it reads

`mdbase.yaml` in the vault root (`settings.types_folder`, `settings.explicit_type_keys`, `settings.exclude`) and every type file in the types folder, in the mdbase v0.3 format (`kind: mdbase.type`). Both are read again when they change. The mdbase plugin does not have to be installed.

A note's types are decided as the spec says: explicit type keys first, otherwise every type whose `match` rule fits (`path_glob`, `fields_present`, `where` with all its operators).

## Limits

- `match.expr` (CEL) is not evaluated. A type that matches only through an expression has no effect here. Next to other match members the expression is skipped.
- Only the Properties editor of a note is covered. Property cells in a base and the forms of other plugins (TaskNotes) keep their own inputs.
- Obsidian chooses the input by the property's type. An enum or link field has to be a Text property, a list a List property, a number a Number property; a Date or Checkbox property is not touched.
- `$ref`, `allOf` and `if`/`then` in a schema are not followed, and a union of different shapes (`anyOf` of a date and a date-time) gives no input rule.

## How it works, and what can break

Obsidian has no public API for property inputs. The plugin wraps the `render` function of every entry (for the tooltip) and replaces the input of the `text`, `number` and `multitext` entries in `app.metadataTypeManager.registeredTypeWidgets` and there it builds its enum and link inputs from Obsidian's own component classes, which it takes from a throwaway render at startup. All of this is internal to Obsidian (checked against 1.15.1) and can change with an update. Each use is guarded: when something is not as expected, the plugin logs to the console and Obsidian's own input is shown.

The menu entry is added the same way: the row object of a property has an internal `showPropertyMenu` method, which is wrapped. When that method is not found, only the command remains.

`src/schema.ts` (constraints and validation), `src/types.ts` (type files and matching) and `src/typefile.ts` (changing a type file) have no Obsidian imports and are covered by `pnpm test`. `src/widgets.ts`, `src/suggest.ts` and `src/rules.ts` are the Obsidian side and are only verifiable in the app.

## Development

```sh
pnpm install
pnpm test            # node's test runner on the pure modules
pnpm build           # type-check, then bundle to main.js
pnpm install-vault   # copy main.js, manifest.json, styles.css into ../notes (or pass a vault path)
```

After `install-vault`, disable and enable the plugin in Obsidian to load the new build.

To release: set the version in `manifest.json` and `package.json`, commit, then push a tag with exactly that version (`0.2.0`, no `v`). The workflow in `.github/workflows/release.yml` runs the tests, builds and publishes the release.
