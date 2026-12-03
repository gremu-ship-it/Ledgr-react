import type { ReactNode } from 'react';

/** Renders the Markdown subset used by Ledgr AI responses (tables, lists, headings, math, inline code). */

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\$[^$]+\$)/g).filter(Boolean);
  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key} className="font-semibold text-slate-900">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={key} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-900">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('$') && part.endsWith('$')) {
      return <code key={key} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.9em]">{part.slice(1, -1)}</code>;
    }
    return <span key={key}>{part}</span>;
  });
}

function splitTableRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isTableDivider = (line: string) => /^\s*\|[\s:|-]+\|\s*$/.test(line);

export function AiChatMarkdown({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    if (line.trim().startsWith('```')) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`pre-${blocks.length}`} className="my-2 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-5 text-slate-100">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Math block
    if (line.trim().startsWith('$$')) {
      const formula = line.trim().replace(/\$\$/g, '');
      blocks.push(
        <div key={`math-${blocks.length}`} className="my-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700">
          {formula}
        </div>,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*---+\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${blocks.length}`} className="my-2 border-slate-200" />);
      i += 1;
      continue;
    }

    // Pipe table
    if (isTableRow(line) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const tableKey = blocks.length;
      blocks.push(
        <div key={`tbl-${tableKey}`} className="my-2 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full min-w-[16rem] border-collapse text-xs">
            <thead className="bg-slate-50">
              <tr>
                {header.map((h, hi) => (
                  <th
                    key={hi}
                    scope="col"
                    className={`border-b border-slate-200 px-2.5 py-1.5 font-semibold text-slate-700 ${hi === 0 ? 'text-left' : 'text-right'}`}
                  >
                    {renderInline(h, `th-${tableKey}-${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-b border-slate-100 last:border-0">
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className={`px-2.5 py-1.5 text-slate-700 ${ci === 0 ? 'text-left' : 'text-right tabular-nums'}`}
                    >
                      {renderInline(cell, `td-${tableKey}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Headings
    const headingMatch = /^#{1,4}\s+(.*)$/.exec(line);
    if (headingMatch) {
      const hKey = blocks.length;
      blocks.push(
        <h4 key={`h-${hKey}`} className="mb-1 mt-2.5 text-sm font-bold text-slate-900 first:mt-0">
          {renderInline(headingMatch[1], `h-${hKey}`)}
        </h4>,
      );
      i += 1;
      continue;
    }

    // Bullet list
    if (/^\s*(?:•|-|\*)\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*(?:•|-|\*)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*(?:•|-|\*)\s+/, ''));
        i += 1;
      }
      const ulKey = blocks.length;
      blocks.push(
        <ul key={`ul-${ulKey}`} className="my-1.5 list-disc space-y-1 pl-5">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `li-${ulKey}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      const olKey = blocks.length;
      blocks.push(
        <ol key={`ol-${olKey}`} className="my-1.5 list-decimal space-y-1 pl-5">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ol-${olKey}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const pKey = blocks.length;
    blocks.push(
      <p key={`p-${pKey}`} className="my-1 leading-relaxed">
        {renderInline(line, `p-${pKey}`)}
      </p>,
    );
    i += 1;
  }

  return <div className="text-sm text-slate-700">{blocks}</div>;
}

export default AiChatMarkdown;
