# Languages

onEHR starts in English. German is included as well, and further languages can be added as files.

## Which language someone sees

The first one that applies:

1. the language chosen in the browser, at the bottom of the navigation or on the sign-in page
2. the setting **Settings → Language** of the installation (`language` in `config.json`)
3. the environment variable `APP_LANGUAGE`, for example `de`
4. English

The language settings of the browser are not used. The second and third also apply to e-mails and to the links patients receive.

## Interface texts as files

The code contains the German texts, and a language is a JSON file from German text to translation:

```json
{ "Speichern": "Save", "{count} Formulare": "{count} forms" }
```

| File | Contains |
| --- | --- |
| `packages/core/locales/<language>.json` | the texts shipped with onEHR |
| `locales/<language>.json` in a plugin | the texts of that plugin |
| `DATA_DIR/locales/<language>.json` | your own wording, or another language such as `fr.json` |

Your own files win over the shipped ones and take effect when the page is loaded again. They only need the texts that differ. Whatever another language lacks is shown in English. Names in braces stand for values and have to stay as they are.

## Forms

A form is written in one language, `settings.defaultLocale` in its file; without it the form is German. Every text can bring translations along, next to the text itself:

```json
{
  "label": "Schweregrad",
  "translations": { "label": { "en": "Severity" } },
  "options": [{ "value": "at0047", "text": "Leicht", "translations": { "text": { "en": "Mild" } } }]
}
```

Both designers edit this in the settings of the form, under **Languages and translations**: the language of the form itself, and each text in the other languages. They travel with the form when it is exported or shared as a package.

People see a form in their own language. Texts without a translation are shown in the language of the form.

## openEHR

An operational template (OPT) carries its terms in several languages, and EHRbase passes them on in the WebTemplate as `localizedNames`, `localizedDescriptions` and `localizedLabels`. onEHR keeps all of them when a template is imported:

- A form generated from a template is written in the language of whoever creates it and has the other languages of the template as translations.
- For an existing form, the dialog **Languages and translations** offers the names of the template for texts that are still missing.
- Templates imported before onEHR had languages have to be imported again first.

The language never changes what is stored. Codes and values are the same in every language, and the text stored with a code stays the one of the template. `COMPOSITION.language` is the language of the form, not that of the person who fills it in.

## For developers

- `t('Speichern')` from `core` returns a text in the current language, `t('{count} Formulare', { count })` fills in values. `msg('…')` marks a constant that is read before the language is known; pass it through `t` where it is shown.
- `node scripts/locales.mjs` lists texts without a translation and translations nobody uses. `--write` removes the unused ones and sorts the files. The tests of `core` check the same.
- Tests read the German texts. For the API, `apps/api/tests/support/german.js` sets the language.
