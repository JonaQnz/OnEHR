import { t } from 'core';
export const openIssuesText = (count: number) => (count === 1 ? t('Eine Angabe muss noch korrigiert werden.') : t('{count} Angaben müssen noch korrigiert werden.', { count }));
