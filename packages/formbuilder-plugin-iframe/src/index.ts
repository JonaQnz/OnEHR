import { PluginActivationContext, PluginManifest, msg } from 'plugin-api';

export const manifest: PluginManifest = {
  id: 'formbuilder-plugin-iframe',
  version: '1.1.0',
  apiVersion: '1.0',
  name: msg('Iframe-Feld'),
  description: msg('Neues Formularfeld „Iframe“: zeigt eine Webseite direkt im Formular.'),
  extensionPoints: ['field', 'renderer'],
  permissions: ['form:read']
};

export function activate(context: PluginActivationContext) {
  context.requirePermission('form:read');

  context.registerFieldType({
    key: 'org.openehr.iframe.field',
    fieldType: 'IframeField',
    label: 'Iframe',
    propertySchema: {
      type: 'object',
      properties: {
        url: { type: 'string', title: msg('Adresse'), description: msg('Die Webseite, die im Formular erscheint, z. B. https://example.org/merkblatt.') },
        height: { type: 'string', title: msg('Höhe'), default: '400px' },
        border: { type: 'boolean', title: msg('Rahmen anzeigen'), default: true }
      }
    }
  });

  context.registerRenderer({
    key: 'org.openehr.iframe.renderer',
    rendererId: 'IframeRenderer',
    fieldTypes: ['IframeField']
  });
}
