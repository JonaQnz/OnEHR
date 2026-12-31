import { t } from 'plugin-api';
import React from 'react';
import type { FrontendPluginRegistrar } from 'plugin-api';

/** The address to show, completed with https:// if the scheme is missing; undefined for anything but a web address. */
export function webAddress(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch { return undefined; }
}

/**
 * What the page in the frame may do. It works as usual, but cannot replace the
 * form around it. A page from onEHR's own address gets no origin: otherwise its
 * scripts would act with the rights of whoever is filling in the form.
 */
export function sandboxFor(address: string, own: string): string {
  const foreign = new URL(address).origin !== own;
  return ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-downloads', ...(foreign ? ['allow-same-origin'] : [])].join(' ');
}

const cssLength = (value: unknown) => (typeof value === 'number' || /^\d+$/.test(String(value ?? '')) ? `${value}px` : String(value || '400px'));

const IframeDesignerPreview = React.forwardRef((props: any, ref: any) => {
  const address = webAddress(props.url);
  return (
    <div ref={ref} style={{
      width: '100%',
      height: cssLength(props.height),
      border: props.border !== false ? '1px solid #ccc' : 'none',
      background: '#f8f9fa',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: '#6c757d',
      minHeight: '100px'
    }}>
      {address ? t('Webseite: {address}', { address }) : props.url ? t('Diese Adresse lässt sich nicht einbetten. Sie muss mit https:// beginnen.') : t('Webseite: noch keine Adresse eingetragen')}
    </div>
  );
});

const IframeRuntimeRenderer = (props: any) => {
  const { node } = props;
  const iframeProps = node.props || {};
  const wanted = webAddress(iframeProps.url || node.url);
  const [address, setAddress] = React.useState(wanted);

  React.useEffect(() => {
    const timer = setTimeout(() => setAddress(wanted), 800); // not on every key stroke while it is edited in the designer
    return () => clearTimeout(timer);
  }, [wanted]);

  if (!address) {
    return (
      <div role="note" style={{ width: '100%', padding: '1rem', background: '#fff7ed', color: '#9a3412', borderRadius: 8 }}>
        {t('Für dieses Feld ist keine gültige Webadresse eingetragen.')}
      </div>
    );
  }

  const title = node.label || t('Eingebettete Webseite');
  return (
    <div style={{ margin: '1rem 0' }}>
      <iframe
        src={address}
        sandbox={sandboxFor(address, window.location.origin)}
        referrerPolicy="no-referrer"
        loading="lazy"
        style={{
          display: 'block',
          width: '100%',
          height: cssLength(iframeProps.height || node.height),
          border: (iframeProps.border !== undefined ? iframeProps.border : node.border) !== false ? '1px solid #ccc' : 'none'
        }}
        title={title}
        allow="fullscreen"
      />
      <small><a href={address} target="_blank" rel="noopener noreferrer">{t('In eigenem Fenster öffnen')}</a></small>
    </div>
  );
};

export function registerFrontendPlugin(register: FrontendPluginRegistrar) {
  
  // Register the Field for the FormBuilder Designer Toolbox
  register.registerField({
    pluginId: 'formbuilder-plugin-iframe',
    key: 'IframeField',
    component: IframeDesignerPreview,
    toolboxItem: {
      element: 'CustomElement',
      name: 'Iframe',
      icon: 'fas fa-window-maximize',
      label: 'Iframe',
      static: true,
      type: 'custom',
      forwardRef: true,
      field_name: 'iframe_',
      hideDefaultProperties: true,
      custom_metadata: {
        type: 'IframeField'
      }
    }
  });

  // Register the Renderer for FormRuntime
  register.registerRenderer({
    pluginId: 'formbuilder-plugin-iframe',
    uiElement: 'IframeField',
    renderer: IframeRuntimeRenderer
  });

}
