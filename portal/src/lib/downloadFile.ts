// Fetch a file with the session and hand it to the browser as a download (the résumé, a candidate's file).

export type DownloadOutcome = { ok: true } | { ok: false; error: string };

export async function downloadFile(url: string, fileName: string, what: string): Promise<DownloadOutcome> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error ?? `${what} could not be downloaded. Try again.` };
    }
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(href);
    return { ok: true };
  } catch {
    return { ok: false, error: `${what} could not be downloaded. Check the connection and try again.` };
  }
}
