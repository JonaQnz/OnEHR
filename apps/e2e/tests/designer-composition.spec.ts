import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { createDraftForm, getForm, uiTestName, UI_TEST_TEMPLATES } from './helpers';

// One shared TEST instance: these specs create real forms under unique
// `UI-Test:` names and never delete them, so they must not race each other.
test.describe('Form Builder + Form Sections: Composition (UI)', () => {
  test.describe.configure({ mode: 'serial' });

  test('builds a two-page composition from three sections, reorders, removes/readds, undoes/redoes, saves, reloads and publishes', async ({ page, request }) => {
    const sections = new Map<string, { id: string; name: string; version: string }>();
    for (const templateId of UI_TEST_TEMPLATES) {
      const section = await createPublishedSection(request, page, templateId);
      sections.set(templateId, section);
    }
    const vitalSigns = requiredSection(sections, 'ui_test_vital_signs_icu.v1');
    const aufnahme = requiredSection(sections, 'ui_test_aufnahme.v1');
    const verlauf = requiredSection(sections, 'ui_test_verlauf.v2');

    // ── create composition and open its builder ────────────────────────────
    const compositionName = uiTestName('composition');
    const created = await createDraftForm(request, compositionName, 'composition');
    const compositionId = String(created.id);

    await page.goto(`/compositions/${compositionId}/builder`);
    await expect(
      page.getByRole('button', { name: 'Neue Seite' }),
      `Composition builder for ${compositionId} did not load its page properties`,
    ).toBeVisible();
    await expect(
      page.locator('.workbench-panel.center input').first(),
      'Composition builder did not render the active page title input',
    ).toHaveValue('Seite 1');

    // ── page 1: vital signs + aufnahme ─────────────────────────────────────
    await addSectionToActivePage(page, vitalSigns);
    await addSectionToActivePage(page, aufnahme);
    await deselectBlock(page);

    // ── add page 2 and place verlauf there ────────────────────────────────
    const addPageButton = page.getByRole('button', { name: 'Neue Seite' });
    await expect(addPageButton, 'Composition builder has no "Neue Seite" button').toBeVisible();
    await addPageButton.click();
    await expect(
      page.locator('.workbench-panel.center input').first(),
      'Clicking "Neue Seite" did not activate the new page',
    ).toHaveValue('Seite 2');
    await expect(activePageSelect(page)).toHaveValue(/.+/);
    await addSectionToActivePage(page, verlauf);
    await deselectBlock(page);

    // ── switch back to page 1: both sections appear in insertion order ────
    await selectActivePage(page, '1. Seite 1');
    await expectCardTitles(page, [vitalSigns.name, aufnahme.name], 'page 1 after creating both pages');

    // ── reorder the two sections on page 1 ────────────────────────────────
    const firstCard = canvasCards(page).first();
    await expect(
      firstCard.locator('.field-title-text'),
      `Expected "${vitalSigns.name}" as the first card on page 1 before reordering`,
    ).toHaveText(vitalSigns.name);
    const moveDown = firstCard.locator('.toolbar-header-buttons [title="Move Down"]');
    await expect(moveDown, 'Canvas card offers no Move Down control to reorder page 1').toBeVisible();
    await moveDown.click();
    await expectCardTitles(page, [aufnahme.name, vitalSigns.name], 'page 1 after Move Down on the first card');

    // ── remove vital signs and add it again at the end ────────────────────
    const vitalCard = canvasCardByTitle(page, vitalSigns.name);
    await expect(vitalCard, `Card for "${vitalSigns.name}" not found on page 1`).toHaveCount(1);
    const deleteControl = vitalCard.locator('.toolbar-header-buttons .delete .fa-trash');
    await expect(deleteControl, `Card for "${vitalSigns.name}" has no delete control`).toBeVisible();
    await deleteControl.click();
    await expectCardTitles(page, [aufnahme.name], 'page 1 after removing vital signs');

    await addSectionToActivePage(page, vitalSigns);
    await deselectBlock(page);

    // Switching pages forces the canvas to remount from the saved-in-state
    // composition definition (react-form-builder2's Preview only loads once).
    await selectActivePage(page, '2. Seite 2');
    await expectCardTitles(page, [verlauf.name], 'page 2 after re-adding vital signs on page 1');
    await selectActivePage(page, '1. Seite 1');
    await expectCardTitles(page, [aufnahme.name, vitalSigns.name], 'page 1 after re-adding vital signs');

    // ── undo and redo one structure change (the re-add) ───────────────────
    const undoButton = page.getByRole('button', { name: 'Rückgängig' });
    const redoButton = page.getByRole('button', { name: 'Wiederholen' });
    await expect(
      undoButton,
      'Composition builder has no Undo button (Rückgängig) for structure changes',
    ).toBeVisible();
    await expect(undoButton, 'Undo button is not enabled after a structure change').toBeEnabled();
    await undoButton.click();
    await expectCardTitles(page, [aufnahme.name], 'page 1 after Undo of adding vital signs');
    await expect(redoButton, 'Redo button (Wiederholen) is not enabled after undo').toBeEnabled();
    await redoButton.click();
    await expectCardTitles(page, [aufnahme.name, vitalSigns.name], 'page 1 after Redo of adding vital signs');

    // ── save, reload and assert persisted pages/order/membership ──────────
    await saveCompositionAndWait(page, compositionId);
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Neue Seite' }),
      'Composition builder did not load after reload',
    ).toBeVisible();
    await expect(
      page.locator('.workbench-panel.center input').first(),
      'Active page title was not restored after reload',
    ).toHaveValue('Seite 1');
    await expectCardTitles(page, [aufnahme.name, vitalSigns.name], 'page 1 after reload');
    await selectActivePage(page, '2. Seite 2');
    await expect(
      page.locator('.workbench-panel.center input').first(),
      'Second page title was not restored after reload',
    ).toHaveValue('Seite 2');
    await expectCardTitles(page, [verlauf.name], 'page 2 after reload');

    const canonical = await getForm(request, compositionId);
    const definition = canonical?.extensions?.['watehr.composition'];
    expect(definition, 'Saved composition canonical_json has no watehr.composition extension').toBeTruthy();
    expect(definition.pages, 'Composition must persist exactly two pages').toHaveLength(2);
    expect(
      definition.pages.map((p: any) => p.title),
      'Composition page titles/order changed during save/reload',
    ).toEqual(['Seite 1', 'Seite 2']);

    const page1 = definition.pages[0];
    const page2 = definition.pages[1];
    expect(Array.isArray(page1.blocks), 'Page 1 blocks missing from persisted composition').toBe(true);
    expect(Array.isArray(page2.blocks), 'Page 2 blocks missing from persisted composition').toBe(true);
    expect(
      page1.blocks.map((block: any) => block.formId),
      'Page 1 section order/membership after reload is not exactly [aufnahme, vital signs]',
    ).toEqual([aufnahme.id, vitalSigns.id]);
    expect(
      page1.blocks.map((block: any) => block.type),
      'All page 1 blocks must be form blocks',
    ).toEqual(['form', 'form']);
    expect(
      page2.blocks.map((block: any) => block.formId),
      'Page 2 section membership after reload is not exactly [verlauf]',
    ).toEqual([verlauf.id]);
    expect(
      page2.blocks.map((block: any) => block.type),
      'All page 2 blocks must be form blocks',
    ).toEqual(['form']);
    expect(
      page1.layout.filter((entry: any) => entry.blockId).map((entry: any) => entry.blockId),
      'Page 1 layout block order does not match its blocks',
    ).toEqual(page1.blocks.map((block: any) => block.id));
    expect(
      page2.layout.filter((entry: any) => entry.blockId).map((entry: any) => entry.blockId),
      'Page 2 layout block order does not match its blocks',
    ).toEqual(page2.blocks.map((block: any) => block.id));

    // ── publish and assert published status ───────────────────────────────
    await publishInLibrary(page, compositionName, 'composition');
    await expect.poll(
      async () => (await getForm(request, compositionId))?.status,
      { timeout: 15_000, message: 'Composition status was not persisted as published' },
    ).toBe('published');
  });
});

// ── composition interaction helpers ─────────────────────────────────────────

function exactText(value: string): RegExp {
  return new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

function activePageSelect(page: Page): Locator {
  return page.locator('label.form-label').filter({ hasText: 'Aktive Seite' }).locator('select');
}

function formSelect(page: Page): Locator {
  return page.locator('label.form-label').filter({ hasText: 'Veröffentlichtes Formular' }).locator('select');
}

function canvasCards(page: Page): Locator {
  return page.locator('.react-form-builder-preview .SortableItem.rfb-item');
}

function canvasCardByTitle(page: Page, title: string): Locator {
  return canvasCards(page).filter({
    has: page.locator('.field-title-text', { hasText: exactText(title) }),
  });
}

async function visibleCardTitles(page: Page): Promise<string[]> {
  const texts = await page.locator('.react-form-builder-preview .SortableItem.rfb-item .field-title-text').allTextContents();
  return texts.map((text) => text.trim());
}

async function expectCardTitles(page: Page, expected: string[], message: string): Promise<void> {
  await expect.poll(
    async () => JSON.stringify(await visibleCardTitles(page)),
    { timeout: 15_000, message: `${message}: expected canvas cards ${JSON.stringify(expected)}` },
  ).toBe(JSON.stringify(expected));
}

async function deselectBlock(page: Page): Promise<void> {
  const titleInput = page.locator('.workbench-panel.center input').first();
  await expect(titleInput, 'Composition page title input is not visible').toBeVisible();
  await titleInput.click();
  await expect(
    page.getByRole('button', { name: 'Neue Seite' }),
    'Composition properties (Neue Seite) did not appear after deselecting the canvas item',
  ).toBeVisible();
}

async function selectActivePage(page: Page, optionLabel: string): Promise<void> {
  const select = activePageSelect(page);
  await expect(select, 'Active page select ("Aktive Seite") is not visible').toBeVisible();
  const option = select.locator('option').filter({ hasText: exactText(optionLabel) });
  await expect(option, `Composition page option "${optionLabel}" not found`).toHaveCount(1);
  const value = await option.getAttribute('value');
  if (!value) throw new Error(`Composition page option "${optionLabel}" has no value`);
  const previous = await select.inputValue();
  await select.selectOption(value);
  await expect.poll(async () => select.inputValue(), {
    timeout: 15_000,
    message: `Active page did not switch to "${optionLabel}"`,
  }).toBe(value);
  if (previous === value) {
    throw new Error(`Active page was already "${optionLabel}" before switching pages`);
  }
}

async function addSectionToActivePage(page: Page, section: { id: string; name: string; version: string }): Promise<void> {
  const addFormButton = page.getByRole('button', { name: /Ganzes Formular/ });
  await expect(addFormButton, 'Composition toolbox has no "Ganzes Formular" button').toBeVisible();
  await addFormButton.click();

  const select = formSelect(page);
  await expect(
    select,
    'Clicking "Ganzes Formular" did not open the Formular-Eigenschaften inspector',
  ).toBeVisible();
  await expect(
    select.locator('option').filter({ hasText: section.name }),
    `Published form section "${section.name}" is not offered in the composition form picker`,
  ).toHaveCount(1);
  const optionValue = await select.locator('option').filter({ hasText: section.name }).getAttribute('value');
  if (!optionValue) throw new Error(`Form picker option for "${section.name}" has no value`);
  await select.selectOption(optionValue);
  await expect(select, `Form picker did not accept section "${section.name}"`).toHaveValue(optionValue);
  await expect(
    page.locator('.workbench-panel.right strong').filter({ hasText: exactText(section.name) }).first(),
    `Formular-Eigenschaften did not show "${section.name}" after selecting it`,
  ).toBeVisible();
}

// ── section creation/publish helpers ───────────────────────────────────────

async function createPublishedSection(
  request: APIRequestContext,
  page: Page,
  templateId: string,
): Promise<{ id: string; name: string; version: string }> {
  const label = templateId.replace(/\.v\d+$/, '');
  const formName = uiTestName(label);
  const created = await createDraftForm(request, formName, 'form');
  const formId = String(created.id);

  await page.goto(`/forms/${formId}/builder`);
  await expect(
    page.getByRole('heading', { name: 'Select a WebTemplate from EHRbase' }),
    `Empty draft ${formId} did not show the WebTemplate picker`,
  ).toBeVisible();
  const templateRow = page.locator('li').filter({ hasText: templateId }).first();
  await expect(
    templateRow,
    `Template ${templateId} is not listed in the WebTemplate picker (is it imported in EHRbase?)`,
  ).toBeVisible();
  await templateRow.getByRole('button', { name: 'Use Template' }).click();

  const workspace = page.locator('[aria-label="Formular-Arbeitsbereich"]');
  await expect(
    workspace,
    `Form section builder for ${templateId} did not appear after selecting its template`,
  ).toBeVisible();
  await expect.poll(
    async () => (await getForm(request, formId))?.sourceTemplates?.[0]?.id || '',
    { timeout: 15_000, message: `Template ${templateId} was not applied to draft ${formId}` },
  ).toBe(templateId);

  await saveDraftAndWait(page, formId);
  await publishInLibrary(page, formName, 'form');
  await expect.poll(
    async () => (await getForm(request, formId))?.status,
    { timeout: 15_000, message: `Form section ${formName} was not published` },
  ).toBe('published');
  const canonical = await getForm(request, formId);
  return { id: formId, name: formName, version: String(canonical?.version || '') };
}

function requiredSection(
  sections: Map<string, { id: string; name: string; version: string }>,
  templateId: string,
): { id: string; name: string; version: string } {
  const section = sections.get(templateId);
  if (!section) throw new Error(`Section for template ${templateId} was not created`);
  return section;
}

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

async function saveCompositionAndWait(page: Page, compositionId: string): Promise<void> {
  const saveButton = page.getByRole('button', { name: 'Speichern', exact: true });
  await expect(saveButton, 'Speichern button is not visible in the composition builder header').toBeVisible();
  await expect(page.locator('.save-status-banner.busy'), 'A save was still running before clicking Speichern').toHaveCount(0);
  const responsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/forms/${compositionId}`) &&
    !response.url().includes('/api/forms/parent/') &&
    response.request().method() === 'PUT',
    { timeout: 30_000 },
  );
  await saveButton.click();
  const response = await responsePromise;
  expect(
    response.ok(),
    `Speichern PUT /api/forms/${compositionId} failed with HTTP ${response.status()}`,
  ).toBe(true);
}

async function publishInLibrary(
  page: Page,
  formName: string,
  kind: 'form' | 'composition',
): Promise<void> {
  await page.goto('/forms');
  await expect(page.getByRole('heading', { name: 'Formulare', level: 1 }), 'Dashboard (Formulare) did not load').toBeVisible();
  const tab = page.getByRole('button', { name: kind === 'form' ? 'Bausteine' : 'Formulare', exact: true });
  await expect(tab, `Dashboard has no "${kind === 'form' ? 'Bausteine' : 'Formulare'}" tab`).toBeVisible();
  await tab.click();

  const row = page.locator('li').filter({ hasText: formName }).first();
  await expect(row, `Row for "${formName}" not found in Bibliothek`).toBeVisible();
  const publishButton = row.getByTitle('Veröffentlichen');
  await expect(publishButton, `"${formName}" has no Publish button in Bibliothek`).toBeVisible();

  const dialogs: string[] = [];
  const onDialog = (dialog: { message(): string; accept(): Promise<void> }) => {
    dialogs.push(dialog.message());
    void dialog.accept();
  };
  page.on('dialog', onDialog);
  try {
    await publishButton.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Veröffentlichen' }).click();
    await expect(
      row.getByText('Veröffentlicht', { exact: true }).first(),
      `"${formName}" was not shown as published in Bibliothek (dialogs: ${JSON.stringify(dialogs)})`,
    ).toBeVisible();
  } finally {
    page.off('dialog', onDialog);
  }
}
