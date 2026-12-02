import { useEffect, useRef, useState } from 'react';
import {
  T,
  Button, Chip, CodeBlock, ConfirmButton, DataTable, Inline, InlineAlert, MetaLine, Spinner, Stack,
} from '@connorhoehn/ui-components/shared';
import type { DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useCapabilities } from '../../lib/capabilities';
import { relativeTime } from '../../lib/relativeTime';
import { writeJson } from '../../lib/writeJson';

// ─── Types ────────────────────────────────────────────────────────────────────

interface LandingZoneFile {
  key: string;
  size: number;
  lastModified: string;
  extension: string;
}

interface FilesResponse {
  files: LandingZoneFile[];
  nextToken: string | null;
}

// ─── Props ────────────────────────────────────────────────────────────────────

export interface LandingZoneBrowserProps {
  kbId: string;
  s3Prefix: string;
  /** Called after an upload or a delete, so a page can refresh what depends on the files. */
  onChange?: () => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileName(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1);
}

function truncateKey(key: string, max = 60): string {
  if (key.length <= max) return key;
  return '…' + key.slice(-(max - 1));
}

// ─── Component ────────────────────────────────────────────────────────────────

export function LandingZoneBrowser({ kbId, s3Prefix, onChange }: LandingZoneBrowserProps) {
  // Uploads POST /api/admin/kb-registry landing-zone (ManageKB); listing stays.
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageKB');
  const [files, setFiles] = useState<LandingZoneFile[]>([]);
  const [nextToken, setNextToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // ─── Fetch helpers ──────────────────────────────────────────────────────────

  async function fetchFiles(token?: string) {
    setLoading(true);
    setError(null);
    try {
      const url = token
        ? `/api/admin/kb-registry/${kbId}/landing-zone/files?limit=50&nextToken=${encodeURIComponent(token)}`
        : `/api/admin/kb-registry/${kbId}/landing-zone/files?limit=50`;

      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data: FilesResponse = await res.json();

      setFiles(prev => token ? [...prev, ...data.files] : data.files);
      setNextToken(data.nextToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load files');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbId]);

  // ─── Upload ─────────────────────────────────────────────────────────────────

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    // Reset input so the same file can be re-selected
    e.target.value = '';

    setUploading(true);
    setError(null);

    try {
      // The route takes the file's bytes as the body and its name as a query
      // parameter (routes/kb-admin.ts); a multipart form was stored as one
      // opaque blob under no name.
      const res = await fetch(
        `/api/admin/kb-registry/${kbId}/landing-zone/upload?filename=${encodeURIComponent(file.name)}`,
        {
          method: 'POST', credentials: 'include', body: file,
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
        },
      );

      const data = (await res.json().catch(() => ({}))) as { file?: { key: string; size: number }; error?: string };
      if (!res.ok || !data.file) throw new Error(data.error ?? `Upload failed: HTTP ${res.status}`);
      setNotice(`${file.name} is in. Run Sync now to index it.`);
      await fetchFiles();
      onChange?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  // ─── Delete ─────────────────────────────────────────────────────────────────

  async function deleteFile(f: LandingZoneFile) {
    setError(null);
    setNotice(null);
    const res = await writeJson<{ documentsRemoved: number }>(
      `/api/admin/kb-registry/${kbId}/landing-zone/files?key=${encodeURIComponent(f.key)}`,
      'DELETE',
    );
    if (!res.ok) { setError(res.error); return; }
    setFiles(prev => prev.filter(x => x.key !== f.key));
    setNotice(`${fileName(f.key)} is deleted, and is gone from the documents list and search.`);
    onChange?.();
  }

  // ─── Table columns ──────────────────────────────────────────────────────────

  const columns: DataTableColumn<LandingZoneFile>[] = [
    {
      key: 'key',
      header: 'Key',
      render: (f) => (
        <Inline gap="xs" wrap={false}>
          <T as="span" title={f.key} size="xs" className="font-mono">
            {truncateKey(f.key)}
          </T>
          {f.extension && (
            <Chip tone="neutral" size="xs" uppercase>
              {f.extension.replace(/^\./, '')}
            </Chip>
          )}
        </Inline>
      ),
    },
    {
      key: 'size',
      header: 'Size',
      render: (f) => <MetaLine className="text-right font-mono" items={[humanSize(f.size)]} />,
    },
    {
      key: 'lastModified',
      header: 'Modified',
      render: (f) => <MetaLine className="text-right whitespace-nowrap" items={[relativeTime(f.lastModified)]} />,
    },
    ...(canManage ? [{
      key: 'actions',
      header: 'Actions',
      render: (f: LandingZoneFile) => (
        <ConfirmButton
          label="Delete"
          question={`Delete ${fileName(f.key)}? It leaves the documents list and search.`}
          confirmLabel="Delete file"
          tone="destructive"
          variant="ghost"
          size="sm"
          onConfirm={() => deleteFile(f)}
          data-testid="landing-zone-delete"
        />
      ),
    }] : []),
  ];

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <Stack gap="md">
      {/* Header row */}
      <Inline gap="sm" justify="between" wrap>
        <CodeBlock className="text-xs" code={`s3://<bucket>/${s3Prefix}`} />

        {canManage && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="shrink-0"
          >
            {uploading ? (
              <>
                <Spinner size="sm" color="var(--color-surface)" />
                Uploading…
              </>
            ) : (
              'Upload File'
            )}
          </Button>
        )}

        {/* Hidden file input — the HTML `hidden` attribute, not a class. It
            is the only affordance behind the Upload button, there is nothing
            for a primitive to own, and with no className it is not a styled
            raw element either. */}
        <input
          ref={fileInputRef}
          type="file"
          hidden
          onChange={handleFileSelected}
        />
      </Inline>

      {/* Error banner */}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {notice && !error && <InlineAlert tone="success">{notice}</InlineAlert>}

      {/* Table */}
      <DataTable
        data={files}
        columns={columns}
        keyField={(f) => f.key}
        loading={loading && files.length === 0}
        emptyMessage={(
          <Stack gap="none" align="center" className="py-8 px-4 text-center">
            <MetaLine className="leading-normal" items={['No files in this landing zone yet.']} />
            <MetaLine size="xs" items={['Upload a document to get started.']} />
          </Stack>
        )}
      />

      {/* Load More */}
      {nextToken && (
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => void fetchFiles(nextToken)}
          className="self-start"
        >
          {loading ? 'Loading…' : 'Load More'}
        </Button>
      )}
    </Stack>
  );
}

export default LandingZoneBrowser;
