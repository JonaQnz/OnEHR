'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const CSS_PATH = path.join(ROOT, 'apps', 'web', 'src', 'styles', 'workbench.css');

const MEDIA_QUERY = '@media (max-width: 768px)';

function findLastMediaBlock(css) {
  const start = css.lastIndexOf(MEDIA_QUERY);
  assert.notStrictEqual(start, -1, `expected a ${MEDIA_QUERY} block`);
  const openBrace = css.indexOf('{', start);
  assert.notStrictEqual(openBrace, -1, 'expected an opening brace after media query');

  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          start,
          end: i + 1,
          content: css.slice(openBrace + 1, i),
        };
      }
    }
  }
  assert.fail('unterminated @media (max-width: 768px) block');
}

function extractRule(block, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : null;
}

function assertDeclaration(block, selector, declaration) {
  const body = extractRule(block, selector);
  assert.ok(body, `expected a ${selector} rule in the mobile media block`);
  assert.match(
    body,
    new RegExp(declaration.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    `expected ${selector} to declare ${declaration}`,
  );
}

const css = fs.readFileSync(CSS_PATH, 'utf8');
const mobileBlock = findLastMediaBlock(css);
const desktopCss = css.slice(0, mobileBlock.start) + css.slice(mobileBlock.end);

test('last 768px media block stacks workbench panels full width', () => {
  assertDeclaration(mobileBlock.content, '.workbench-panels', 'flex-direction: column');
  assertDeclaration(mobileBlock.content, '.workbench-panel.left', 'width: 100%');
  assertDeclaration(mobileBlock.content, '.workbench-panel.right', 'width: 100%');
});

test('last 768px media block lets header wrap and page scroll', () => {
  assertDeclaration(mobileBlock.content, '.workbench-header', 'flex-wrap: wrap');
  assertDeclaration(mobileBlock.content, '.workbench-container', 'height: auto');
});

test('desktop panel widths remain unchanged outside the mobile media block', () => {
  assert.match(
    desktopCss,
    /\.workbench-panel\.left\s*\{[^}]*width:\s*320px/,
    'expected desktop .workbench-panel.left width: 320px',
  );
  assert.match(
    desktopCss,
    /\.workbench-panel\.right\s*\{[^}]*width:\s*360px/,
    'expected desktop .workbench-panel.right width: 360px',
  );
});
