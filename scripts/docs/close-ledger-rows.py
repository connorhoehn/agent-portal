#!/usr/bin/env python3
"""Close ledger rows and mark the audit findings they fixed.

    python3 scripts/docs/close-ledger-rows.py <commit> "<date>" <rows> <findings> "<what changed>"

  <rows>      comma-separated ledger ids to delete from docs/ledger.md (e.g. W-9,W-10); "" for none
  <findings>  comma-separated audit finding ids to mark fixed (e.g. WB-41,WB-42); "" for none

It deletes each row, appends "- Fixed: <date>, `<commit>`. <what>" to each finding's block in the
audit's area documents, adds one line under "Fixed since the audit" in the audit's top document,
and rewrites the ledger's "N rows are open" count. Run scripts/docs/check-links.mjs afterwards.
"""
import glob
import re
import sys

LEDGER = 'docs/ledger.md'
AUDIT = 'docs/audits/app-gap-audit-2026-11-30.md'
AREAS = 'docs/audits/app-gap-audit-2026-11-30/*.md'


def main():
    if len(sys.argv) != 6:
        sys.exit(__doc__)
    commit, date, rows, findings, what = sys.argv[1:]
    rows = [r for r in rows.split(',') if r]
    findings = [f for f in findings.split(',') if f]

    ledger = open(LEDGER).read()
    for row in rows:
        lines = [x for x in ledger.split('\n') if x.startswith('| %s |' % row)]
        if len(lines) != 1:
            print('%s: row not found' % row)
            continue
        ledger = ledger.replace(lines[0] + '\n', '')
        print('%s: row removed' % row)
    count = len(re.findall(r'^\| [A-Z]{1,2}-\d+ \|', ledger, re.M))
    ledger = re.sub(r'\*\*\d+ rows are open:\*\*', '**%d rows are open:**' % count, ledger)
    open(LEDGER, 'w').write(ledger)

    marked = []
    for path in sorted(glob.glob(AREAS)):
        text = open(path).read()
        changed = False
        for finding in findings:
            head = re.search(r'^#### %s:.*$' % re.escape(finding), text, re.M)
            if not head:
                continue
            nxt = re.search(r'^#{2,4} ', text[head.end():], re.M)
            end = head.end() + nxt.start() if nxt else len(text)
            block = text[head.start():end]
            if '- Fixed:' in block:
                print('%s: already marked' % finding)
                continue
            block = block.rstrip('\n') + '\n- Fixed: %s, `%s`. %s\n\n' % (date, commit, what)
            text = text[:head.start()] + block + text[end:]
            marked.append(finding)
            changed = True
        if changed:
            open(path, 'w').write(text)
    for finding in findings:
        if finding not in marked:
            print('%s: not marked (not found, or already fixed)' % finding)

    audit = open(AUDIT).read()
    ids = ', '.join(findings)
    of = ' (ledger %s)' % ', '.join(rows) if rows else ''
    line = '- %s, `%s`%s%s. %s' % (date, commit, ': ' + ids if ids else '', of, what)
    entries = [m for m in re.finditer(r'^- \d+ \w+, `[0-9a-f]+`.*$', audit, re.M)]
    if entries:
        at = entries[-1].end()
        audit = audit[:at] + '\n' + line + audit[at:]
        open(AUDIT, 'w').write(audit)
    print('%d rows are open' % count)


if __name__ == '__main__':
    main()
