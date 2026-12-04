# Prompt: add or complete a language

Use it to complete the English or Spanish catalogs, to add a language, or to override the product's
wording. Languages today: `pt-BR` (the source), `en`, `es`.

## Fill in

| Placeholder | Example |
|---|---|
| `{{locale}}` | `es` (an existing locale), or a new one such as `fr` |
| `{{scope}}` | "Studio and chat", "plugin greeting", "product overrides only" |
| `{{glossary}}` | "client = cliente, board = tablero, version = versión, handoff = traspaso a una persona" |
| `{{tone}}` | "formal, second person singular" |

## Prompt

~~~text
Complete the {{locale}} translation for: {{scope}}. Glossary: {{glossary}}. Tone: {{tone}}.

Read first:
1. AGENTS.md
2. docs/i18n.md (how a language is chosen, what is translated, how to add one)
3. docs/extending/theming-and-languages.md
4. packages/core/src/i18n.js (the header explains the catalog format and the three locations)

How it works, so you do not guess: the Portuguese source text is the key. A catalog is a flat JSON object
{ "source text": "translation" }. Files: locales/<locale>.json (core, Studio, chat),
plugins/<id>/locales/<locale>.json (one plugin), config/locales/<locale>.json (product overrides, win over both).
A translation keeps exactly the same {variables} as its key. A missing entry shows the source text.

Constraints:
- Edit catalogs only. Do not rewrite source strings in code, and do not translate model prompts or tool
  descriptions unless docs/i18n.md says they are translated.
- Never change a key. If a key is wrong in the source, report it.
- Keep every {variable} identical, in any order. Keep punctuation, markdown and line breaks that carry meaning.
- Use the glossary consistently. Keep product and technical names (Studio, dsh, pgvector, blueprint, plugin) as they are.
- A new locale must be added everywhere the supported languages are listed. Find them with:
  grep -rn "pt-BR" packages scripts apps config | grep -v node_modules
  and add the locale to each list, to the language picker if there is one, and to a test.
- Do not machine-translate silently: list the entries you were unsure about at the end of your answer.

Steps:
1. Find what is missing for {{locale}} in {{scope}} (compare the keys of the source with the catalog).
2. Translate it. Keep entries sorted as the file already is.
3. Validate the catalogs and run the language tests.
4. If you added a locale, add it to the lists and tests you found, and say so.

Do not say it is done until the acceptance commands pass.
~~~

## Acceptance

```bash
node -e "import('./packages/core/src/i18n.js').then(async ({readCatalog,catalogProblems})=>{const {readdirSync,existsSync}=await import('node:fs');const dirs=['locales',...readdirSync('plugins').map(p=>'plugins/'+p+'/locales'),'config/locales'].filter(existsSync);const files=dirs.flatMap(d=>readdirSync(d).filter(f=>f.endsWith('.json')).map(f=>d+'/'+f));let bad=0;for(const f of files){const p=catalogProblems(readCatalog(f));if(p.length){bad++;console.log(f,p)}}console.log(files.length+' catalogs, '+bad+' with problems');process.exit(bad?1:0)})"
node --test test/i18n.test.mjs
pnpm check && pnpm test
```

The first prints `N catalogs, 0 with problems`: every file parses, every value is non-empty text, and
no translation lost or invented a `{variable}`. Look at the result by hand too: start `pnpm dev` and
open Studio and a client's chat in the new language.
