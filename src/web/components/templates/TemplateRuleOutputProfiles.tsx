import type { ClientCapabilities } from '../../../domain/templates/capabilities';
import { TEMPLATE_CLIENTS, TEMPLATE_CLIENT_IDS, type TemplateClientId } from '../../../shared/clients';
import type { TemplateRuleOutput } from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import type { TemplateWorkspace } from './useTemplateWorkspace';

type RuleProfile = NonNullable<TemplateRuleOutput['profiles'][TemplateClientId]>;

export function TemplateRuleOutputProfiles({
  workspace,
  readOnly,
  onEditCode,
  clientCapabilities,
}: {
  workspace: TemplateWorkspace;
  readOnly: boolean;
  onEditCode: () => void;
  clientCapabilities: Readonly<Record<TemplateClientId, ClientCapabilities>>;
}) {
  const { t } = useI18n();
  const settings = workspace.resolvedBody?.ruleOutput;
  const disabled = readOnly || workspace.isSaving || workspace.hasInvalidCode;

  function selectProfile(client: TemplateClientId, profile: RuleProfile | '') {
    const profiles = { ...settings?.profiles };
    if (profile) profiles[client] = profile;
    else delete profiles[client];
    const hasSettings =
      Object.keys(profiles).length > 0 || settings?.urlOverrides?.length || settings?.urlCardOrder?.length;
    workspace.applyOp({ op: 'setRuleOutput', ruleOutput: hasSettings ? { ...settings, profiles } : null });
  }

  return (
    <Card data-testid="workbench-rule-output">
      <CardHeader>
        <CardTitle className="text-base">{t('workbench.outputTitle')}</CardTitle>
        <CardDescription>{t('workbench.outputDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {TEMPLATE_CLIENT_IDS.map((client) => (
            <label key={client} className="grid gap-1 text-sm">
              {TEMPLATE_CLIENTS[client].label}
              <select
                className="min-w-0 rounded-md border border-border bg-surface px-2 py-1.5 text-sm"
                disabled={disabled}
                value={settings?.profiles[client] ?? ''}
                data-testid={`rule-output-profile-${client}`}
                onChange={(event) => selectProfile(client, event.target.value as RuleProfile | '')}
              >
                <option value="">{t('workbench.outputDefault')}</option>
                <option
                  value="native-geo"
                  disabled={!['native', 'partial'].includes(clientCapabilities[client].geosite)}
                >
                  {t('workbench.outputNative')}
                </option>
                <option value="url-rulesets">{t('workbench.outputUrl')}</option>
              </select>
            </label>
          ))}
        </div>
        {!readOnly ? (
          <Button className="self-start" variant="outline" size="sm" onClick={onEditCode}>
            {t('workbench.outputYaml')}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
