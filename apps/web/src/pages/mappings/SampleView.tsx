import { t } from 'core';
import { useEffect, useMemo, useRef } from 'react';
import { jsonLines, valuesAt } from './jsonLines';

const NONE: readonly string[] = [];

/** A document as JSON, with the values of the chosen target marked and scrolled into view. */
export function SampleView({ resource, paths = NONE, label = t('FHIR-Ressource') }: { resource: unknown; paths?: readonly string[]; label?: string }) {
  const lines = useMemo(() => jsonLines(resource), [resource]);
  const key = paths.join('\n');
  const marked = useMemo(() => new Set(valuesAt(resource, new Set(key.split('\n'))).map(({ pointer }) => pointer)), [resource, key]);
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>('.is-marked');
    if (box.current && first) box.current.scrollTop = first.offsetTop - box.current.clientHeight / 2 + first.clientHeight;
  }, [key, lines]);
  return <pre ref={box} className="mapping-json" tabIndex={0} aria-label={label}>{lines.map((line, index) => <span
    key={index} className={`${marked.has(line.pointer) && line.kind !== 'close' ? 'is-marked' : ''}`} style={{ paddingLeft: `${line.depth * 1.1 + 0.8}em` }}>
    {line.key !== undefined && <b>{`"${line.key}": `}</b>}<i className={`is-${line.kind}`}>{line.text}</i>{'\n'}
  </span>)}</pre>;
}
