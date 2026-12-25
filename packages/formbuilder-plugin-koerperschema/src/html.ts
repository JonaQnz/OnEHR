/** Puts the page together: style, the start values and the scripts, all in one text, as the closed frame needs it. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Target } from './fields';
import { STYLE } from './style';

export interface Start {
  /** `read`: the form is finished. `try`: on the plugin's own page, without a form. */
  mode: 'edit' | 'read' | 'try';
  fields: readonly Target[];
  field?: string;
}

// The same compiled files run here and in the page, so text rules exist only once. They import
// nothing but each other; a few lines of loader are enough.
const MODULES = ['body', 'text', 'draw', 'page'];
let scripts: string | undefined;
const load = () => (scripts ??= MODULES.map((name) => `define('./${name}',function(exports,require){${readFileSync(join(__dirname, `${name}.js`), 'utf8').replace(/<\/(script)/gi, '<\\/$1')}\n});`).join('\n'));

export const page = (start: Start): string => `<!doctype html><html lang="de"><head><style>${STYLE}</style></head><body><div id="app"></div><script>
(function(){var made={},known={};function define(name,make){known[name]=make}
function require(name){if(!made[name]){made[name]={};known[name](made[name],require)}return made[name]}
${load()}
require('./page').start(${JSON.stringify(start).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ')})})();
</script></body></html>`;
