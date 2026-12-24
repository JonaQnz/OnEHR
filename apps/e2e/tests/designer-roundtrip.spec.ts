import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createDraftForm, getForm, uiTestName } from './helpers';

// One shared TEST instance: these specs create real forms under unique
// `UI-Test:` names and never delete them, so they must not race each other.
test.describe('Form Builder + Form Sections: UI Export/Import Roundtrip', () => {
  test.describe.configure({ mode: 'serial' });

  test('exports ui_test_aufnahme via the UI, imports the download via the UI and preserves layout, bindings, conditions and labels', async ({ page, request }) => {
    const templateId = 'ui_test_aufnahme.v1';
    const formName = uiTestName('roundtrip-aufnahme');
    const created = await createDraftForm(request, formName, 'form');
    const originalId = String(created.id);

    // ── create the section through the UI template picker ─────────────────
    await page.goto(`/forms/${originalId}/builder`);
    await expect(
      page.getByRole('heading', { name: 'Select a WebTemplate from EHRbase' }),
      `Empty draft ${originalId} did not show the WebTemplate picker`,
    ).toBeVisible();
    const templateRow = page.locator('li').filter({ hasText: templateId }).first();
    await expect(
      templateRow,
      `Template ${templateId} is not listed in the WebTemplate picker (is it imported in EHRbase?)`,
    ).toBeVisible();
    await templateRow.getByRole('button', { name: 'Use Template' }).click();
    await expect(
      page.locator('[aria-label="Formular-Arbeitsbereich"]'),
      `Form section builder did not appear after selecting ${templateId}`,
    ).toBeVisible();
    await expect.poll(
      async () => (await getForm(request, originalId))?.sourceTemplates?.[0]?.id || '',
      { timeout: 15_000, message: `Template ${templateId} was not applied to draft ${originalId}` },
    ).toBe(templateId);
    await saveDraftAndWait(page, originalId);

    // ── export through the UI export page and capture the download ────────
    await page.goto(`/forms/${originalId}/export`);
    await expect(page.getByRole('heading', { name: 'Formular exportieren' }), 'UI export page did not load').toBeVisible();
    const fullExportButton = page.getByRole('button', { name: /Sicherung herunterladen/ });
    await expect(
      fullExportButton,
      'UI export page has no "Full Form Export (1:1)" download button',
    ).toBeVisible();
    await expect(fullExportButton, 'Full Form Export (1:1) download button stayed disabled').toBeEnabled({ timeout: 30_000 });

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      fullExportButton.click(),
    ]);
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('Browser did not provide a local path for the exported form download');
    const exportedPayload = JSON.parse(readFileSync(downloadPath, 'utf8'));
    expect(
      exportedPayload?.exportVersion,
      `Downloaded full export is not a version 1.0 import payload: ${JSON.stringify(exportedPayload).slice(0, 200)}`,
    ).toBe('1.0');
    expect(exportedPayload?.form, 'Downloaded full export contains no form definition').toBeTruthy();

    // ── import that exact file through the Dashboard UI import ────────────
    await page.goto('/forms');
    await expect(page.getByRole('heading', { name: 'Formulare', level: 1 }), 'Dashboard (Formulare) did not load').toBeVisible();
    const importButton = page.getByRole('button', { name: /Importieren/ });
    await expect(importButton, 'Dashboard has no "Import Form" button').toBeVisible();

    const dialogs: string[] = [];
    const onDialog = (dialog: { message(): string; accept(): Promise<void> }) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    };
    page.on('dialog', onDialog);
    let importedId: string;
    try {
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 15_000 }),
        importButton.click(),
      ]);
      await fileChooser.setFiles(downloadPath);
      try {
        await page.waitForURL(/\/forms\/[^/]+\/builder$/, { timeout: 30_000 });
      } catch (error) {
        throw new Error(
          `Importing the downloaded export through the UI did not open the imported form builder ` +
          `(dialogs: ${JSON.stringify(dialogs)}). ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      page.off('dialog', onDialog);
    }

    const importedMatch = new URL(page.url()).pathname.match(/^\/forms\/([^/]+)\/builder$/);
    expect(importedMatch, `Expected builder URL after UI import, got ${page.url()}`).toBeTruthy();
    importedId = decodeURIComponent(importedMatch![1]);
    expect(importedId, 'UI import reused the original form id instead of creating a new draft').not.toBe(originalId);

    // ── compare the persisted canonical definitions ───────────────────────
    const originalCanonical = await getForm(request, originalId);
    const importedCanonical = await getForm(request, importedId);
    expect(originalCanonical, `Original form ${originalId} has no canonical_json`).toBeTruthy();
    expect(importedCanonical, `Imported form ${importedId} has no canonical_json`).toBeTruthy();

    const original = stripVolatileMetadata(originalCanonical);
    const imported = stripVolatileMetadata(importedCanonical);

    expect(
      imported.layout,
      'Layout (including field bindings and validation conditions) changed during UI export/import',
    ).toEqual(original.layout);
    expect(
      imported.bindings,
      'openEHR bindings changed during UI export/import',
    ).toEqual(original.bindings);
    expect(
      collectConditions(imported.layout),
      'Validation conditions changed during UI export/import',
    ).toEqual(collectConditions(original.layout));
    expect(
      collectLabels(imported),
      'Field labels (locales and layout labels) changed during UI export/import',
    ).toEqual(collectLabels(original));
  });
});

// ── canonical comparison helpers ───────────────────────────────────────────

const VOLATILE_KEYS = new Set(['id', 'parent_id', 'name', 'version', 'status']);

function isTimestampKey(key: string): boolean {
  return /^(createdAt|updatedAt|created_at|updated_at|timestamp|timestamps)$/i.test(key);
}

/** Removes only identity/version/status/timestamp fields from the canonical
 * definition; layout structure, bindings, conditions and labels are kept. */
function stripVolatileMetadata<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripVolatileMetadata(item)) as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (VOLATILE_KEYS.has(key) || isTimestampKey(key)) continue;
    result[key] = stripVolatileMetadata(child);
  }
  return result as T;
}

function collectConditions(layout: any): Array<Record<string, unknown>> {
  const conditions: Array<Record<string, unknown>> = [];
  const walk = (node: any, path: string) => {
    if (!node || typeof node !== 'object') return;
    const condition: Record<string, unknown> = {};
    for (const key of ['required', 'validation', 'validationRegex', 'validationSeverity', 'validationMessage']) {
      if (node[key] !== undefined) condition[key] = node[key];
    }
    if (Object.keys(condition).length > 0) conditions.push({ path, ...condition });
    if (Array.isArray(node.children)) {
      node.children.forEach((child: any, index: number) => walk(child, `${path}/${index}`));
    }
  };
  walk(layout, 'layout');
  return conditions;
}

function collectLabels(canonical: any): Record<string, string> {
  const labels: Record<string, string> = {};
  const walk = (node: any, path: string) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.label === 'string') labels[`layout:${path}`] = node.label;
    if (Array.isArray(node.children)) {
      node.children.forEach((child: any, index: number) => walk(child, `${path}/${index}`));
    }
  };
  walk(canonical?.layout, 'root');
  const locales = canonical?.locales;
  if (locales && typeof locales === 'object') {
    for (const [locale, entries] of Object.entries<any>(locales)) {
      if (!entries || typeof entries !== 'object') continue;
      for (const [selector, entry] of Object.entries<any>(entries)) {
        labels[`locale:${locale}:${selector}`] = String(entry?.label ?? '');
      }
    }
  }
  return labels;
}

// ── UI helpers ─────────────────────────────────────────────────────────────

async function saveDraftAndWait(page: Page, formId: string): Promise<void> {
  const saveButton = page.getByRole('button', { name: /Save Draft/i });
  await expect(saveButton, 'Save Draft button is not visible in the form section builder header').toBeVisible();
  await expect(page.locator('.save-status-banner.busy'), 'A save was still running before clicking Save Draft').toHaveCount(0);
  const responsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/forms/${formId}`) &&
    !response.url().includes('/api/forms/parent/') &&
    response.request().method() === 'PUT',
    { timeout: 30_000 },
  );
  await saveButton.click();
  const response = await responsePromise;
  expect(
    response.ok(),
    `Save Draft PUT /api/forms/${formId} failed with HTTP ${response.status()}`,
  ).toBe(true);
}
