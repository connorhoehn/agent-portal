// Configuration — the certification target level. The cohort motions are not edited here (AT-7, audit AS-12):
// the cohort chips, filters and the New team form read the MOTIONS constant, so the stored motions fed nothing.
// Read-only for everyone except program-lead, who holds ManageAssessmentConfig
// (docs/assessment-tenant.md "Roles (Cedar)" — changing the rubric target level is
// program-lead only; separation of duties from the assessor/lead-assessor roles that can
// score and publish but not reconfigure the program).

import { useEffect, useState } from 'react';
import {
  Button,
  FormField,
  FormRow,
  Inline,
  InlineAlert,
  LoadingState,
  PageHeader,
  Stack,
  PageSection,
  Select,
  T,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useCapabilities } from '../../lib/capabilities';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { sendJson } from '../../lib/writeJson';
import { configurationChangedLine, targetChangePrompt } from './configurationGate';
import type { AssessmentConfiguration } from './secondaryTypes';

const LEVEL_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `Level ${n}` }));


export default function ConfigurationPage() {
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageAssessmentConfig');

  const { data: fetched, isLoading: loading, error } = useFetch<AssessmentConfiguration>('/api/assessment/configuration');
  const [config, setConfig] = useState<AssessmentConfiguration | null>(null);
  const [saving, setSaving] = useState(false);
  // AT-5 (audit AS-39): the server's sentence when a new target level would
  // change teams' headlines; shown in place until confirmed or cancelled.
  const [targetPrompt, setTargetPrompt] = useState<string | null>(null);

  // Editable local copy, seeded once the read lands; edits mutate this copy, never `fetched` directly.
  // The cohort motions are no longer edited here (AT-7, audit AS-12): no other page read them.
  useEffect(() => { if (fetched) setConfig(fetched); }, [fetched]);

  async function save(confirmTargetChange = false) {
    if (!config || !canManage) return;
    setSaving(true);
    try {
      const payload = confirmTargetChange ? { ...config, confirm_target_change: true } : config;
      const body = await sendJson<AssessmentConfiguration>('/api/assessment/configuration', 'PUT', payload);
      setConfig(body);
      setTargetPrompt(null);
      toastSuccess(null, 'Configuration saved');
    } catch (err) {
      const prompt = targetChangePrompt(err);
      if (prompt) setTargetPrompt(prompt);
      else toastError(null, 'Could not save', (err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack gap="lg">
      <PageHeader title="Configuration" description="The certification target level used across every team's assessment." />
      {config && configurationChangedLine(config) && (
        <T size="xs" tone="secondary" data-testid="configuration-last-changed">{configurationChangedLine(config)}</T>
      )}

      {!canManage && (
        <InlineAlert tone="info">
          Only a program lead can change these settings — everything below is read-only for your role.
        </InlineAlert>
      )}

      {loading ? (
        <LoadingState label="Loading configuration…" />
      ) : error ? (
        <InlineAlert tone="error">{error}</InlineAlert>
      ) : config ? (
        <>
          <PageSection
            size="sm"
            title="Certification target"
            description={`The level every team's headline measures against. Levels 4 and 5 always require observed evidence regardless of this setting.`}
          >
            <FormRow>
              <FormField label="Target level">
                {(wiring) => (
                  <Select
                    {...wiring}
                    value={String(config.target_level)}
                    onChange={(e) => { setTargetPrompt(null); setConfig({ ...config, target_level: Number(e.target.value) }); }}
                    options={LEVEL_OPTIONS}
                    disabled={!canManage}
                  />
                )}
              </FormField>
            </FormRow>
            {targetPrompt && (
              <InlineAlert tone="warning" data-testid="target-change-confirm">
                <Stack gap="sm">
                  <T size="sm">{targetPrompt}</T>
                  <Inline gap="sm">
                    <Button size="sm" variant="primary" onClick={() => void save(true)} disabled={saving} data-testid="target-change-confirm-button">
                      Confirm and save
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setTargetPrompt(null)} disabled={saving}>
                      Cancel
                    </Button>
                  </Inline>
                </Stack>
              </InlineAlert>
            )}
          </PageSection>

          {canManage && (
            <Inline justify="end">
              <Button onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
            </Inline>
          )}
        </>
      ) : null}
    </Stack>
  );
}
