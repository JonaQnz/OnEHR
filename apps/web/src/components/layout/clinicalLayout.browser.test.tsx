import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { CompositionPage } from 'core';
import { CompositionPageLayout } from './CompositionPageLayout';
import FormRuntime from '../FormRuntime';

// LAYOUT_BROWSER_TEST=1 npm test --workspace=web -- clinicalLayout.browser
// Set LAYOUT_BROWSER_TEST=chrome to use installed Chrome instead of bundled Chromium.
it.skipIf(!process.env.LAYOUT_BROWSER_TEST)('measures desktop, tablet and phone layout in Chromium', async () => {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: process.env.LAYOUT_BROWSER_TEST === 'chrome' ? 'chrome' : undefined });
  try {
    const page = await browser.newPage();
    const composition: CompositionPage = {
      id: 'one', title: 'Test',
      blocks: ['a', 'b', 'c'].map(id => ({ id, type: 'text', content: id })),
      layout: [
        { id: 'group', element: 'FieldSet', label: 'Gruppe' },
        { id: 'row', element: 'ThreeColumnRow', parentId: 'group' },
        { id: 'left', element: 'block', parentId: 'row', column: 1, blockId: 'a' },
        { id: 'middle', element: 'block', parentId: 'row', column: 2, blockId: 'b' },
        { id: 'right', element: 'block', parentId: 'row', column: 3, blockId: 'c' },
      ],
    };
    const definition = {
      id: 'test', name: 'Test', version: '1.0.0', bindings: {}, locales: {}, sourceTemplates: [],
      layout: { type: 'form', children: [{ type: 'row', gap: '16px', children: [4, 8].map(spanLarge => ({
        type: 'column', spanLarge, spanMedium: 6, spanSmall: 12,
        children: [{ type: 'paragraph', content: String(spanLarge) }],
      })) }] },
    };
    const html = renderToStaticMarkup(<div className="clinical-composition">
      <CompositionPageLayout page={composition} renderBlock={block => <div key={block.id}>{block.id}</div>} />
      <FormRuntime definition={definition as any} showSubmit={false} showHeader={false} />
    </div>);
    const css = ['src/pages/clinicalRuntime.css', 'src/components/layout/formRows.css']
      .map(path => readFileSync(path, 'utf8')).join('\n');
    await page.setContent(`<style>${css}</style>${html}`);
    for (const width of [1200, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      const boxes = (selector: string) => page.locator(selector).evaluateAll(nodes =>
        nodes.map(node => { const { x, y, width } = node.getBoundingClientRect(); return { x, y, width }; }));
      const [a, b, c] = await boxes('.clinical-slot');
      const [left, right] = await boxes('.form-row-slot');
      if (width === 375) {
        expect(a.y).toBeLessThan(b.y);
        expect(b.y).toBeLessThan(c.y);
        expect(left.y).toBeLessThan(right.y);
      } else {
        expect(a.y).toEqual(c.y);
        expect(a.x).toBeLessThan(b.x);
        expect(b.x).toBeLessThan(c.x);
        expect(right.x - left.x - left.width).toBeCloseTo(16, 0);
        if (width === 1200) expect(right.width).toBeGreaterThan(left.width * 1.9);
        else expect(right.width).toBeCloseTo(left.width, 0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  } finally {
    await browser.close();
  }
}, 30000);
