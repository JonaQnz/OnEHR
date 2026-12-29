'use strict';
// A plugin that uses most extension points, for the plugin loader tests.
module.exports = {
  manifest: {
    id: 'org.test.sample',
    version: '1.0.0',
    apiVersion: '1.0',
    name: 'Sample',
    extensionPoints: ['field', 'settings', 'form', 'designer', 'runtime', 'dataProvider', 'lifecycle', 'widget'],
    permissions: ['form:read', 'form:write', 'ehrbase:read'],
  },
  activate(context) {
    context.registerFieldType({ key: 'org.test.sample.quantity', fieldType: 'input-quantity', label: 'Quantity', propertySchema: { type: 'object' } });
    context.registerSettingsPanel({ key: 'org.test.sample.settings', panelId: 'org.test.sample.settings', label: 'Settings', propertySchema: { type: 'object' } });
    context.registerFormAction({ key: 'org.test.sample.check', actionId: 'org.test.sample.check', label: 'Check', placement: 'toolbar' });
    context.registerDesignerPanel({ key: 'org.test.sample.designer', panelId: 'org.test.sample.designer', label: 'Designer', placement: 'right', propertySchema: { type: 'object' } });
    context.registerRuntimeAction({ key: 'org.test.sample.runtime', actionId: 'org.test.sample.runtime', label: 'Runtime', placement: 'toolbar' });
    context.registerFormDataProvider({
      id: 'sample-workflow',
      displayName: 'Sample Workflow',
      capabilities: ['submit'],
      async load() { return { data: {} }; },
      async submit() { return { status: 'submitted' }; },
    });
    context.registerWidgetPackage({
      key: 'org.test.sample.clinical', packageId: 'clinical', label: 'Klinische Übersicht',
      widgets: [{
        id: 'laboratory-analytes', title: 'Laborwerte', aqlFunction: { packageName: 'laboratory', name: 'analyteResults' },
        requiredContext: ['ehrId'], columns: { value: 'magnitude', label: 'analyteName', time: 'recordedAt' }, chart: { type: 'line', x: 'recordedAt', y: 'magnitude' },
      }],
    });
    context.registerHook('beforeFormSave', ({ data }) => {
      const extensions = data && typeof data.extensions === 'object' && data.extensions && !Array.isArray(data.extensions) ? data.extensions : {};
      return { data: { ...(data || {}), extensions: { ...extensions, 'org.test.sample': { checked: true } } } };
    });
  },
};
