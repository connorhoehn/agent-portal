// Piece CO8-profile-composer (ledger CO-8, audit AG-16): the candidate profile has the tenant's record composer for
// every role that opens it, on screen, and it does what its help says. Reads only.
//   CO8.a  the hiring manager (the profile beside the openings rail): the composer sits in the viewport under the record;
//          "show recordings" opens the Recordings tab; a phrase it does not take says why and changes nothing
//   CO8.b  the interviewer (no rail): the same composer, on screen, and "show résumé" opens the Résumé tab
export default async function run({ portal, SEED, record, signIn, out }) {
  const step = async (name, fn) => {
    try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, e instanceof Error ? e.message.split('\n')[0] : String(e)); }
  };
  const walk = async (who, label, phrase, tab) => {
    const ctx = await signIn(who);
    const p = await ctx.newPage();
    try {
      await p.goto(`${portal}/interviews/candidates/${SEED.candidates.ingrid}`, { waitUntil: 'domcontentloaded' });
      await p.getByTestId('interviews-candidate-profile').waitFor({ timeout: 30_000 });
      const host = p.getByTestId('collection-command-host').first();
      await host.waitFor({ timeout: 20_000 });
      const box = await host.boundingBox();
      const vh = p.viewportSize()?.height ?? 900;
      const onScreen = !!box && box.y >= 0 && box.y + box.height <= vh + 1;
      const chip = /\b(Filter|Commands)(?: or ask)? · /.exec((await host.innerText()).replace(/\s+/g, ' '))?.[1] ?? 'none';
      const input = host.locator('[contenteditable="true"]').first();
      const say = async (text) => {
        await input.click();
        await p.keyboard.type(text);
        await p.keyboard.press('Enter');
        const line = host.locator('[data-testid="collection-command-result"]').first();
        await line.waitFor({ timeout: 10_000 });
        const said = (await line.innerText()).replace(/\s+/g, ' ');
        const tone = await line.getAttribute('data-tone');
        await line.getByRole('button').first().click().catch(() => null);
        return { said, tone };
      };
      const shown = await say(phrase);
      const opened = await p.getByTestId(`interviews-profile-tab-${tab}`).getAttribute('aria-selected');
      const refused = await say('move this candidate to offer');
      const file = `${out}/CO8-${label}.png`;
      await p.screenshot({ path: file });
      return { ok: onScreen && chip === 'Commands' && opened === 'true' && /^Showing /.test(shown.said) && refused.tone === 'danger' && /No changes were made/.test(refused.said),
        detail: `composer ${box ? `${Math.round(box.y)}–${Math.round(box.y + box.height)} of ${vh}` : 'not drawn'}; chip ${chip}; "${phrase}" said "${shown.said.slice(0, 40)}", tab selected ${opened}; refusal ${refused.tone} "${refused.said.slice(0, 90)}"; CO8-${label}.png` };
    } finally {
      await ctx.close();
    }
  };
  await step('CO8.a', () => walk(SEED.cast.hiringManager, 'hiring-manager', 'show recordings', 'recordings'));
  await step('CO8.b', () => walk(SEED.cast.interviewer, 'interviewer', 'show résumé', 'resume'));
}
