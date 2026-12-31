// The package entry is the only public contract: consumers import from
// 'plugin-api', never from dist/manifest, dist/contracts or dist/registry.
export * from './manifest';
export * from './contracts';
// Texts of a plugin in several languages: its translations are in locales/<language>.json next to package.json.
export { currentLanguage, currentLocale, msg, t } from 'core';
export { PluginRegistry, withTimeout } from './registry';
