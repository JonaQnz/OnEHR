import { t } from 'core';
import { useEffect, useRef, useState } from 'react';
import { ClipboardCopy, Download, FileSpreadsheet, FileText } from 'lucide-react';
import type { MappingTemplateDetail } from 'core';
import { download, mappingCsv, mappingWishes } from './exportMapping';
import type { FlowField } from './flowModel';

/** Hands the results on: the open wishes for whoever maintains the mapping, or all fields as a table. */
export function ExportMenu({ detail, fields, shown }: { detail: MappingTemplateDetail; fields: FlowField[]; shown: FlowField[] }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (!menu.current?.open || ('key' in event ? event.key !== 'Escape' : menu.current.contains(event.target as Node))) return;
      menu.current.open = false;
      if ('key' in event) { event.preventDefault(); menu.current.querySelector('summary')?.focus(); }
    };
    // Before the page hears of it: Escape closes the menu first and the details only after that.
    window.addEventListener('pointerdown', close, true); window.addEventListener('keydown', close, true);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close, true); };
  }, []);

  const wishes = fields.filter(({ plan }) => plan && plan.state !== 'done').length;
  const name = `${detail.templateId}-fhir-mapping`;
  const copy = () => void navigator.clipboard?.writeText(mappingWishes(detail, fields)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); }).catch(() => undefined);
  return <details ref={menu} className="flow-menu">
    <summary className="btn btn-secondary"><Download size={15} /> {t('Exportieren')}</summary>
    <div>
      <button type="button" disabled={!wishes} onClick={copy}><ClipboardCopy size={15} />
        <span><strong>{copied ? t('Kopiert') : t('Wunschliste kopieren')}</strong><small>{wishes ? t('{value} fürs Mapping-Team', { value: wishes === 1 ? t('Ein geplantes Ziel') : t('{wishes} geplante Ziele', { wishes }) }) : t('Noch keine Ziele geplant')}</small></span></button>
      <button type="button" disabled={!wishes} onClick={() => download(`${name}.md`, mappingWishes(detail, fields), 'text/markdown;charset=utf-8')}><FileText size={15} />
        <span><strong>{t('Wunschliste als Datei')}</strong><small>{t('Markdown, passt in jedes Ticket')}</small></span></button>
      <button type="button" onClick={() => download(`${name}.csv`, mappingCsv(detail, shown), 'text/csv;charset=utf-8')}><FileSpreadsheet size={15} />
        <span><strong>{shown.length === fields.length ? t('Alle Felder') : t('Felder des Formulars')} {t('für Excel')}</strong><small>{t('Mit Zielen und Übersetzungen')}</small></span></button>
    </div>
  </details>;
}
