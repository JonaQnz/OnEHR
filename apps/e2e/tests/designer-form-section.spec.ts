import { test, expect, type Locator, type Page } from '@playwright/test';
import { createDraftForm, getForm, uiTestName, UI_TEST_TEMPLATES } from './helpers';

// One shared TEST instance: these specs create real drafts under unique
// `UI-Test:` names and never delete them, so they must not race each other.
test.describe('Form Builder + Form Sections (UI)', () => {
  test.describe.configure({ mode: 'serial' });

  for (const templateId of UI_TEST_TEMPLATES) {
    const isMobileTagged = templateId === 'ui_test_aufnahme.v1';
    const title = `designer builds, edits, undoes/redoes, saves and publishes ${templateId}${isMobileTagged ? ' @mobile' : ''}`;

    test(title, async ({ page, request }) => {
      const isMobile = test.info().project.name === 'mobile';
      const formName = uiTestName(templateId.replace(/\.v\d+$/, ''));
      const created = await createDraftForm(request, formName, 'form');
      const formId = String(created.id);

      // ── (a) create draft, open builder, pick template ───────────────────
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
      await expect(workspace, 'Form builder workspace did not appear after selecting the template').toBeVisible();

      // (b) record generated bindings and canonical field metadata before edits
      await expect.poll(async () => {
        const canonical = await getForm(request, formId);
        return canonical?.sourceTemplates?.[0]?.id || '';
      }, { timeout: 15_000 }).toBe(templateId);

      const baselineCanonical = await getForm(request, formId);
      const baselineBindings = collectBindings(baselineCanonical);
      expect(
        Object.keys(baselineBindings).length,
        `Template ${templateId} generated no bindings to preserve`,
      ).toBeGreaterThan(0);

      const baselineLeaves = collectValueLeaves(baselineCanonical);
      expect(
        baselineLeaves.length,
        `Template ${templateId} must generate at least two bound value fields`,
      ).toBeGreaterThanOrEqual(2);

      const leafFieldCards = page.locator(
        '.react-form-builder-preview .rfb-item:not(.group-fieldset-container):has(> div > .toolbar-header .field-title-info)',
      );
      await expect.poll(async () => leafFieldCards.count(), { timeout: 15_000 }).toBe(baselineLeaves.length);

      const needsCondition = templateId === 'ui_test_aufnahme.v1';
      const optionalIndex = baselineLeaves.findIndex((leaf) => !leaf.required && (!needsCondition || leaf.type === 'input-text'));
      const anyOptionalIndex = baselineLeaves.findIndex((leaf) => !leaf.required);
      const field1Index = optionalIndex >= 0 ? optionalIndex : anyOptionalIndex;
      expect(
        field1Index,
        `Template ${templateId} has no optional field that can be marked mandatory`,
      ).toBeGreaterThanOrEqual(0);

      const field2Index = baselineLeaves.findIndex((_, index) => index !== field1Index);
      expect(field2Index, `Template ${templateId} needs a second field for the stale-inspector check`).toBeGreaterThanOrEqual(0);

      const conditionIndex = needsCondition ? baselineLeaves.findIndex((leaf) => leaf.type === 'input-text') : -1;
      if (needsCondition) {
        expect(
          conditionIndex,
          `Template ${templateId} has no input-text field to add a validation condition to`,
        ).toBeGreaterThanOrEqual(0);
      }

      const uniqueSuffix = Math.random().toString(36).slice(2, 6);
      const labelA = `UI-Test Label A ${uniqueSuffix}`;
      const labelB = `UI-Test Label B ${uniqueSuffix}`;
      const labelSecond = `UI-Test Second ${uniqueSuffix}`;
      const labelPublished = `UI-Test Published ${uniqueSuffix}`;
      const helpText = `UI-Test Hilfe ${uniqueSuffix}`;
      const conditionRegex = '^UI-TEST-[A-Z0-9]+$';

      const openCard = async (card: Locator, expectedLabel: string) => {
        await card.locator('.field-title-text').first().click();
        await expect(
          fieldLabelInput(page),
          'Field inspector did not open with a Field Label input for the selected canvas field',
        ).toBeVisible();
        await expect(
          fieldLabelInput(page),
          `Inspector did not switch to the canvas field labelled "${expectedLabel}"`,
        ).toHaveValue(expectedLabel);
      };

      // At 390 px steps (a), one optional-field edit (label + mandatory) and
      // the reload persistence checks for both are required.
      if (isMobile) {
        const mobileLabel = `UI-Test Mobile ${uniqueSuffix}`;
        const mobileCard = leafFieldCards.nth(field1Index);
        await openCard(mobileCard, baselineLeaves[field1Index].label);
        await setFieldLabel(page, mobileLabel);
        await expect(titleText(page, mobileLabel), `Canvas did not show mobile label "${mobileLabel}"`).toBeVisible();
        const mobileRequired = requiredCheckbox(page);
        await expect(mobileRequired, 'Required checkbox missing for bound field at mobile viewport').not.toBeChecked();
        await mobileRequired.check();
        await expect(mobileRequired, 'Required checkbox did not become checked at mobile viewport').toBeChecked();
        await expect(
          mobileCard.locator('.label-required'),
          'Mandatory field did not show its Required badge on the canvas at mobile viewport',
        ).toBeVisible();

        await saveDraftAndWait(page, formId);
        await page.reload();
        await expect(workspace, 'Workspace missing after reload at mobile viewport').toBeVisible();
        await expect(
          page.getByRole('heading', { name: 'Select a WebTemplate from EHRbase' }),
          'Template selection was not persisted after reload at mobile viewport',
        ).toHaveCount(0);
        const reloadedCanonical = await getForm(request, formId);
        expect(reloadedCanonical?.sourceTemplates?.[0]?.id, 'Template id lost after reload').toBe(templateId);
        assertBindingsPreserved(baselineBindings, collectBindings(reloadedCanonical), templateId);
        await expect.poll(async () => leafFieldCards.count(), { timeout: 15_000 }).toBe(baselineLeaves.length);
        const reloadedLeaf = collectValueLeaves(reloadedCanonical).find((leaf) => leaf.label === mobileLabel);
        expect(
          reloadedLeaf,
          `Mobile label edit "${mobileLabel}" was not persisted in canonical_json.layout`,
        ).toBeTruthy();
        expect(
          reloadedLeaf?.required,
          `Mobile mandatory toggle for "${mobileLabel}" was not persisted`,
        ).toBe(true);
        await expect(
          titleText(page, mobileLabel),
          `Mobile label "${mobileLabel}" is not visible on the canvas after reload`,
        ).toBeVisible();
        await expect(
          leafFieldCards.nth(field1Index).locator('.label-required'),
          `Required badge for "${mobileLabel}" is missing on the canvas after reload at mobile viewport`,
        ).toBeVisible();
        return;
      }

      // ── (c) edit label/help/mandatory/condition, preview repeatable group ─
      const field1Card = leafFieldCards.nth(field1Index);
      await openCard(field1Card, baselineLeaves[field1Index].label);

      await helpTextInput(page).fill(helpText);
      await helpTextInput(page).blur();
      await expect(helpTextInput(page), 'Help text did not stay in the inspector').toHaveValue(helpText);

      const required = requiredCheckbox(page);
      await expect(required, 'Required checkbox missing for bound field').not.toBeChecked();
      await required.check();
      await expect(required, 'Required checkbox did not become checked').toBeChecked();
      await expect(
        field1Card.locator('.label-required'),
        'Mandatory field did not show its Required badge on the canvas',
      ).toBeVisible();

      if (needsCondition) {
        if (conditionIndex !== field1Index) {
          await openCard(leafFieldCards.nth(conditionIndex), baselineLeaves[conditionIndex].label);
        }
        const regexInput = regexRuleInput(page);
        await expect(
          regexInput,
          'Inspector did not offer the Regeln/Regex-Muster condition editor for the input-text field',
        ).toBeVisible();
        await regexInput.fill(conditionRegex);
        await regexInput.blur();
        await expect(regexInput, 'Condition regex was not kept in the inspector').toHaveValue(conditionRegex);

        // Verify the repeatable group from the template renders its add control.
        const repeatableGroup = findRepeatableContainer(baselineCanonical.layout);
        expect(
          repeatableGroup,
          `Template ${templateId} has no repeatable container to verify in Preview`,
        ).toBeTruthy();
        await page.getByRole('button', { name: 'Preview', exact: true }).click();
        const addEntryButton = page.getByRole('button', { name: /Eintrag hinzufügen/ }).first();
        await expect(
          addEntryButton,
          `Repeatable group "${repeatableGroup?.label || repeatableGroup?.id}" did not show its add control in Preview`,
        ).toBeVisible();
        await page.getByRole('button', { name: 'Designer', exact: true }).click();
        await expect(workspace, 'Designer workspace did not return after Preview').toBeVisible();
        // Re-open the field explicitly: switching tabs remounts the canvas.
        await openCard(leafFieldCards.nth(field1Index), baselineLeaves[field1Index].label);
      }

      // ── (d) edit the SAME field twice: label A, then label B ─────────────
      await setFieldLabel(page, labelA);
      await expect(titleText(page, labelA), `Canvas did not show label A "${labelA}"`).toBeVisible();
      await setFieldLabel(page, labelB);
      await expect(titleText(page, labelB), `Canvas did not show label B "${labelB}"`).toBeVisible();

      // ── (e) undo once -> A, redo -> B, edit another field -> first stays B
      const undoButton = page.getByRole('button', { name: 'Rückgängig' });
      const redoButton = page.getByRole('button', { name: 'Wiederholen' });
      await expect(undoButton, 'Undo button (Rückgängig) is not visible').toBeEnabled();
      await undoButton.click();
      await expect(
        titleText(page, labelA),
        `Undo did not restore label A "${labelA}" on the canvas (canvas showed no label A)`,
      ).toBeVisible();
      await expect(
        titleText(page, labelB),
        'Undo left label B visible - the two edits were collapsed into one history step',
      ).toHaveCount(0);

      await expect(redoButton, 'Redo button (Wiederholen) is not enabled after undo').toBeEnabled();
      await redoButton.click();
      await expect(
        titleText(page, labelB),
        `Redo did not restore label B "${labelB}" on the canvas`,
      ).toBeVisible();

      const field2Card = leafFieldCards.nth(field2Index);
      await openCard(field2Card, baselineLeaves[field2Index].label);
      await setFieldLabel(page, labelSecond);
      await expect(titleText(page, labelSecond), 'Second field label did not update').toBeVisible();
      await expect(
        titleText(page, labelB),
        `Editing the second field overwrote the first field's label B "${labelB}" with stale inspector state`,
      ).toBeVisible();

      // Reorder two adjacent sibling fields using the canvas Move Down control.
      const reorderIndex = baselineLeaves.findIndex(
        (leaf, index) => index < baselineLeaves.length - 1 && leaf.parentKey === baselineLeaves[index + 1].parentKey,
      );
      expect(
        reorderIndex,
        `Template ${templateId} has no two adjacent sibling fields that can be reordered`,
      ).toBeGreaterThanOrEqual(0);
      const labelsBeforeReorder = await visibleLeafLabels(page);
      const moveDown = leafFieldCards
        .nth(reorderIndex)
        .locator('.toolbar-header-buttons [title="Move Down"]');
      await expect(moveDown, 'Canvas offers no Move Down control on the field card').toBeVisible();
      await moveDown.click();
      await expect.poll(
        async () => JSON.stringify(await visibleLeafLabels(page)),
        { timeout: 15_000, message: 'Canvas field order did not change after clicking Move Down' },
      ).not.toBe(JSON.stringify(labelsBeforeReorder));
      const orderAfterReorder = await visibleLeafLabels(page);
      expect(orderAfterReorder.length, 'Canvas lost fields while reordering').toBe(labelsBeforeReorder.length);

      // ── (f) save, reload, assert every edit persisted + bindings intact ──
      await expect.poll(async () => {
        const canonical = await getForm(request, formId);
        const leaves = collectValueLeaves(canonical);
        const edited = leaves.find((leaf) => leaf.label === labelB);
        return JSON.stringify({
          order: leaves.map((leaf) => leaf.label),
          help: edited?.description,
          required: edited?.required,
          regex: needsCondition ? (leaves.some((leaf) => leaf.validationRegex === conditionRegex) ? conditionRegex : null) : null,
        });
      }, { timeout: 30_000 }).toBe(JSON.stringify({
        order: orderAfterReorder,
        help: helpText,
        required: true,
        regex: needsCondition ? conditionRegex : null,
      }));

      await saveDraftAndWait(page, formId);
      await page.reload();
      await expect(workspace, 'Form builder workspace missing after page.reload()').toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Select a WebTemplate from EHRbase' }),
        'Template selection was lost after reload',
      ).toHaveCount(0);

      await expect(titleText(page, labelB), `Label B "${labelB}" is not visible after reload`).toBeVisible();
      await expect(titleText(page, labelSecond), `Second label "${labelSecond}" is not visible after reload`).toBeVisible();
      await expect.poll(async () => JSON.stringify(await visibleLeafLabels(page)), { timeout: 15_000 })
        .toBe(JSON.stringify(orderAfterReorder));

      const reloadedCanonical = await getForm(request, formId);
      const reloadedLeaves = collectValueLeaves(reloadedCanonical);

      // Open the first field again to assert inspector-visible edits.
      await titleText(page, labelB).first().click();
      await expect(fieldLabelInput(page), 'Inspector did not reopen for the edited field after reload').toBeVisible();
      await expect(fieldLabelInput(page), 'Field label not restored in inspector').toHaveValue(labelB);
      await expect(helpTextInput(page), 'Help text not restored in inspector after reload').toHaveValue(helpText);
      await expect(requiredCheckbox(page), 'Required flag not restored after reload').toBeChecked();
      if (needsCondition) {
        if (conditionIndex !== field1Index) {
          const conditionedIndex = reloadedLeaves.findIndex((leaf) => leaf.validationRegex === conditionRegex);
          expect(conditionedIndex, 'Condition field not found in persisted canonical layout').toBeGreaterThanOrEqual(0);
          await leafFieldCards.nth(conditionedIndex).locator('.field-title-text').first().click();
          await expect(
            fieldLabelInput(page),
            'Inspector did not switch to the conditioned field after reload',
          ).toHaveValue(reloadedLeaves[conditionedIndex].label);
        }
        await expect(regexRuleInput(page), 'Condition regex not restored after reload').toHaveValue(conditionRegex);
      }

      assertBindingsPreserved(baselineBindings, collectBindings(reloadedCanonical), templateId);

      // ── (g) publish, new draft via UI, change label, publish again ───────
      await publishViaDashboard(page, formName, 'form');
      await expect.poll(async () => (await getForm(request, formId))?.status, { timeout: 15_000 }).toBe('published');
      const firstVersion = String((await getForm(request, formId))?.version || '');
      expect(firstVersion, `First published version is not a published semver: "${firstVersion}"`).toMatch(/^[1-9]\d*\.\d+\.\d+/);

      const dashboardRow = formRow(page, formName);
      const newDraftButton = dashboardRow.getByTitle('Create New Draft from Published');
      await expect(newDraftButton, 'Published form row has no New Draft button').toBeVisible();
      await newDraftButton.click();
      await page.waitForURL(/\/forms\/[^/]+\/builder$/, { timeout: 15_000 });
      const draftMatch = new URL(page.url()).pathname.match(/^\/forms\/([^/]+)\/builder$/);
      expect(draftMatch, `Expected builder URL after New Draft, got ${page.url()}`).toBeTruthy();
      const draftId = decodeURIComponent(draftMatch![1]);
      expect(draftId, 'New Draft reused the published form id instead of creating a new version').not.toBe(formId);
      await expect(workspace, 'New draft builder did not load').toBeVisible();

      await expect(titleText(page, labelB), 'New draft did not copy the published fields').toBeVisible();
      await titleText(page, labelB).first().click();
      await expect(fieldLabelInput(page), 'Inspector did not open in new draft').toBeVisible();
      await expect(fieldLabelInput(page), 'Unexpected field open in new draft inspector').toHaveValue(labelB);
      await setFieldLabel(page, labelPublished);
      await expect.poll(async () => {
        const canonical = await getForm(request, draftId);
        return collectValueLeaves(canonical).some((leaf) => leaf.label === labelPublished);
      }, { timeout: 30_000 }).toBe(true);
      await saveDraftAndWait(page, draftId);

      await publishViaDashboard(page, formName, 'form');
      await expect.poll(async () => (await getForm(request, draftId))?.status, { timeout: 15_000 }).toBe('published');
      const secondCanonical = await getForm(request, draftId);
      const secondVersion = String(secondCanonical?.version || '');
      expect(
        compareSemver(secondVersion, firstVersion),
        `Expected published version to increase after second publish, got ${firstVersion} -> ${secondVersion}`,
      ).toBeGreaterThan(0);
      expect(
        collectValueLeaves(secondCanonical).some((leaf) => leaf.label === labelPublished),
        'Label changed in the new draft was not present in the second published version',
      ).toBe(true);
    });
  }
});

// ── helpers ─────────────────────────────────────────────────────────────────

type BindingSnapshot = Record<string, { path: string; rmType: string }>;

interface ValueLeaf {
  id: string;
  name: string;
  label: string;
  type: string;
  required: boolean;
  description: string;
  validationRegex: string | undefined;
  parentKey: string;
}

const NON_VALUE_TYPES = new Set([
  'form', 'container', 'row', 'column', 'section', 'tab',
  'header', 'paragraph', 'line-break', 'button', 'alert', 'text',
]);

function collectBindings(canonical: any): BindingSnapshot {
  const out: BindingSnapshot = {};
  const bindings = canonical?.bindings;
  if (!bindings || typeof bindings !== 'object') return out;
  for (const [fieldName, entry] of Object.entries<any>(bindings)) {
    const openehr = entry?.openehr;
    if (!openehr?.path) continue;
    out[fieldName] = { path: String(openehr.path), rmType: String(openehr.rmType || '') };
  }
  return out;
}

function assertBindingsPreserved(before: BindingSnapshot, after: BindingSnapshot, templateId: string): void {
  for (const [fieldName, expected] of Object.entries(before)) {
    const actual = after[fieldName];
    expect(actual, `Binding key "${fieldName}" disappeared from canonical_json.bindings after editing/saving ${templateId}`).toBeTruthy();
    expect(actual.path, `Archetype path for "${fieldName}" changed after save/reload`).toBe(expected.path);
    expect(actual.rmType, `rmType for "${fieldName}" changed after save/reload`).toBe(expected.rmType);
  }
}

function collectValueLeaves(canonical: any): ValueLeaf[] {
  const leaves: ValueLeaf[] = [];
  const walk = (node: any, parentKey: string) => {
    if (!node || typeof node !== 'object') return;
    if (!NON_VALUE_TYPES.has(String(node.type)) && node.binding?.path) {
      const name = String(node.name || node.id || '');
      const localeLabel = canonical?.locales?.en?.[`[name='${name}']`]?.label;
      leaves.push({
        id: String(node.id || name),
        name,
        label: String(localeLabel || node.label || name),
        type: String(node.type || ''),
        required: node.required === true,
        description: String(node.description || node.helpText || ''),
        validationRegex: node.validation?.regex ? String(node.validation.regex) : undefined,
        parentKey,
      });
    }
    const nextKey = `${parentKey}/${String(node.id || node.name || node.label || 'container')}`;
    if (Array.isArray(node.children)) node.children.forEach((child: any) => walk(child, nextKey));
  };
  walk(canonical?.layout, 'root');
  return leaves;
}

function findRepeatableContainer(node: any): any | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (node.type === 'container' && node.repeatable === true) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findRepeatableContainer(child);
      if (found) return found;
    }
  }
  return undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exactText(value: string): RegExp {
  return new RegExp(`^${escapeRegExp(value)}$`);
}

function titleText(page: Page, label: string): Locator {
  return page.locator('.react-form-builder-preview .field-title-text').filter({ hasText: exactText(label) });
}

function rightPanel(page: Page): Locator {
  return page.locator('.workbench-panel.right');
}

function inspectorFieldGroup(page: Page, label: string): Locator {
  return rightPanel(page)
    .locator('.inspector-field-group')
    .filter({ has: page.locator('label', { hasText: exactText(label) }) });
}

function fieldLabelInput(page: Page): Locator {
  return inspectorFieldGroup(page, 'Field Label').locator('input').first();
}

function helpTextInput(page: Page): Locator {
  return inspectorFieldGroup(page, 'Help Text').locator('textarea').first();
}

function regexRuleInput(page: Page): Locator {
  return inspectorFieldGroup(page, 'Regex-Muster').locator('input').first();
}

function requiredCheckbox(page: Page): Locator {
  return rightPanel(page)
    .locator('label.inspector-checkbox-row')
    .filter({ hasText: /Required/ })
    .locator('input[type="checkbox"]')
    .first();
}

async function setFieldLabel(page: Page, label: string): Promise<void> {
  const input = fieldLabelInput(page);
  await expect(input, 'Field Label input is not visible in the inspector').toBeVisible();
  await input.fill(label);
  await input.blur();
  await expect(titleText(page, label), `Canvas did not render label "${label}" after blur`).toBeVisible();
}

async function visibleLeafLabels(page: Page): Promise<string[]> {
  const texts = await page.locator('.react-form-builder-preview .field-title-text').allTextContents();
  return texts.map((text) => text.trim());
}

async function saveDraftAndWait(page: Page, formId: string): Promise<void> {
  const saveButton = page.getByRole('button', { name: /Save Draft/i });
  await expect(saveButton, 'Save Draft button is not visible in the builder header').toBeVisible();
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

function formRow(page: Page, formName: string): Locator {
  return page.locator('li').filter({ hasText: formName }).first();
}

async function publishViaDashboard(
  page: Page,
  formName: string,
  kind: 'form' | 'composition' = 'form',
): Promise<void> {
  await page.goto('/forms');
  await expect(page.getByRole('heading', { name: 'Formulare', level: 1 }), 'Dashboard (Formulare) did not load').toBeVisible();
  // The default 'Formulare' tab lists only compositions (Dashboard.tsx);
  // Form Sections live under the 'Bausteine' tab, so switch before searching.
  await page.getByRole('button', { name: kind === 'form' ? 'Bausteine' : 'Formulare', exact: true }).click();
  const row = formRow(page, formName);
  await expect(row, `Form row for "${formName}" not found in Bibliothek`).toBeVisible();
  const publishButton = row.getByTitle('Veröffentlichen');
  await expect(publishButton, `Form "${formName}" has no Publish button in Bibliothek`).toBeVisible();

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
      `Form "${formName}" was not shown as published in Bibliothek (dialogs: ${JSON.stringify(dialogs)})`,
    ).toBeVisible();
  } finally {
    page.off('dialog', onDialog);
  }
}

function compareSemver(a: string, b: string): number {
  const parse = (value: string) => {
    const match = value.match(/^(\d+)\.(\d+)\.(\d+)/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) throw new Error(`Cannot compare non-semver versions "${a}" and "${b}"`);
  for (let index = 0; index < 3; index += 1) {
    if (pa[index] !== pb[index]) return pa[index] - pb[index];
  }
  return 0;
}
