import enMessages from '../../../../packages/react-form-builder2/src/language-provider/locales/en-us.json';

/** Locale used by the designer's react-intl provider (matches the canvas library). */
export const DESIGNER_LOCALE = 'en';

/** Message keys the react-form-builder2 canvas expects from react-intl. */
export const designerMessages: Record<string, string> = enMessages as Record<string, string>;
