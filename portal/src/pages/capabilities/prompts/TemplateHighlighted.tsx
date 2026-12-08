// Read-only template view: line numbers in a gutter, `{{variables}}` picked
// out in the accent colour.
//
// Not `CodeBlock` — the library highlighter has no notion of a mustache
// placeholder, and picking those out is the entire point of this view. The
// gutter and the code column share `leading-[1.7]`; changing one without the
// other slides the numbers off their lines. A template viewer with placeholder
// highlighting is a library gap (CodeBlock `language="template"`); until it
// ships, both columns are drawn with `T` (an Inline underneath, so each
// column and line says `block` and a placeholder says `inline`).

import { Fragment } from 'react';
import { Inline, T } from '@connorhoehn/ui-components/shared';

const LINE_CLASS = 'block min-h-[1.7em]';

function HighlightedLine({ line }: { line: string }) {
  const parts = line.split(/({{[^}]+}})/g);
  return (
    <>
      {parts.map((part, i) =>
        /^{{[^}]+}}$/.test(part)
          ? <T key={i} weight="semibold" className="inline text-[var(--color-optimize)]">{part}</T>
          : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

export function TemplateHighlighted({ text }: { text: string }) {
  const lines = text.split('\n');
  const gutterWidth = String(lines.length).length;

  return (
    <Inline gap="none" wrap={false} align="stretch" className="min-h-full">
      <T
        as="div"
        size="sm"
        tone="tertiary"
        aria-hidden
        className="block flex-none select-none border-r border-border bg-surface-inset py-5 pl-5 pr-3 text-right font-mono leading-[1.7]"
      >
        {lines.map((_, i) => (
          <T key={i} className={LINE_CLASS}>{String(i + 1).padStart(gutterWidth, ' ')}</T>
        ))}
      </T>
      <T
        as="div"
        size="sm"
        className="block min-w-0 flex-1 whitespace-pre-wrap break-words px-6 py-5 font-mono leading-[1.7]"
      >
        {lines.map((line, i) => (
          <T key={i} className={LINE_CLASS}><HighlightedLine line={line} /></T>
        ))}
      </T>
    </Inline>
  );
}
