import { useMutation } from '@tanstack/react-query';
import { Eye, Lock, RotateCcw, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { formatApiError } from '../../lib/api';
import {
  buildCustomNodeUri,
  CUSTOM_NODE_FORM_PROTOCOLS,
  parseUriToFormInput,
  SS_CIPHER_OPTIONS,
  validateSingleNodeUri,
  type CustomNodeFormInput,
  type CustomNodeFormProtocol,
} from '../../lib/custom-node-uri';
import {
  createCustomNode,
  revealCustomNode,
  updateCustomNode,
  type CustomNodeSummary,
} from '../../lib/custom-nodes-api';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';

type InputMode = 'paste' | 'manual';

type CustomNodeFormDialogProps = {
  open: boolean;
  mode: 'create' | 'edit';
  node: CustomNodeSummary | null;
  inTelegram: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
};

const selectClassName =
  'h-9 w-full rounded-[var(--radius-md)] border border-border bg-surface px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50';

export function CustomNodeFormDialog({
  open,
  mode,
  node,
  inTelegram,
  onOpenChange,
  onSaved,
}: CustomNodeFormDialogProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();

  const [inputMode, setInputMode] = useState<InputMode>('paste');
  const [nameInput, setNameInput] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [uriInput, setUriInput] = useState('');

  // Manual form fields
  const [protocol, setProtocol] = useState<CustomNodeFormProtocol>('ss');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [cipher, setCipher] = useState<string>(SS_CIPHER_OPTIONS[0]);
  const [password, setPassword] = useState('');
  const [uuid, setUuid] = useState('');
  const [tls, setTls] = useState(true);
  const [serverName, setServerName] = useState('');
  const [transport, setTransport] = useState<'tcp' | 'ws'>('tcp');
  const [wsPath, setWsPath] = useState('');
  const [insecure, setInsecure] = useState(false);

  const [manualTouched, setManualTouched] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [revealedInForm, setRevealedInForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const revealRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  const resetSensitiveState = () => {
    revealRequestIdRef.current += 1;
    setUriInput('');
    setHost('');
    setPort('443');
    setCipher(SS_CIPHER_OPTIONS[0]);
    setPassword('');
    setUuid('');
    setTls(true);
    setServerName('');
    setTransport('tcp');
    setWsPath('');
    setInsecure(false);
    setManualTouched(false);
    setRevealing(false);
    setRevealedInForm(false);
    setFormError(null);
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revealRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    resetSensitiveState();
    if (!open) return;
    if (mode === 'edit' && node) {
      setInputMode('paste');
      setNameInput(node.name);
      setEnabled(node.enabled);
      if (node.protocol === 'ss' || node.protocol === 'vless' || node.protocol === 'hysteria2') {
        setProtocol(node.protocol);
      } else {
        setProtocol('ss');
      }
    } else {
      setInputMode('paste');
      setNameInput('');
      setEnabled(true);
      setProtocol('ss');
    }
  }, [open, mode, node?.id]);

  const applyFormInput = (parsed: CustomNodeFormInput) => {
    setProtocol(parsed.protocol);
    setHost(parsed.host);
    setPort(String(parsed.port));
    if (parsed.name && !nameInput.trim()) {
      setNameInput(parsed.name);
    }
    if (parsed.protocol === 'ss') {
      setCipher(parsed.cipher);
      setPassword(parsed.password);
    } else if (parsed.protocol === 'vless') {
      setUuid(parsed.uuid);
      setTls(parsed.tls);
      setServerName(parsed.serverName ?? '');
      setTransport(parsed.transport);
      setWsPath(parsed.wsPath ?? '');
    } else {
      setPassword(parsed.password);
      setServerName(parsed.serverName ?? '');
      setInsecure(Boolean(parsed.insecure));
    }
    setManualTouched(true);
  };

  const handleRevealFill = async () => {
    if (mode !== 'edit' || !node || inTelegram || revealing) return;
    const requestId = ++revealRequestIdRef.current;
    const targetNodeId = node.id;
    setRevealing(true);
    setFormError(null);
    try {
      const data = await revealCustomNode(targetNodeId);
      if (!isMountedRef.current || requestId !== revealRequestIdRef.current) return;
      if (data.id !== targetNodeId) return;

      setRevealedInForm(true);
      const parsed = parseUriToFormInput(data.uri);
      if (parsed) {
        applyFormInput(parsed);
        setUriInput(data.uri);
        setInputMode('manual');
      } else {
        setUriInput(data.uri);
        setInputMode('paste');
      }
    } catch (error) {
      if (!isMountedRef.current || requestId !== revealRequestIdRef.current) return;
      const message = formatApiError(error, locale);
      setFormError(message);
      notify({ title: message, variant: 'danger' });
    } finally {
      if (isMountedRef.current && requestId === revealRequestIdRef.current) {
        setRevealing(false);
      }
    }
  };

  const buildCurrentFormInput = (): CustomNodeFormInput => {
    const trimmedName = nameInput.trim() || undefined;
    if (protocol === 'ss') {
      return {
        protocol: 'ss',
        host,
        port,
        cipher,
        password,
        ...(trimmedName ? { name: trimmedName } : {}),
      };
    }
    if (protocol === 'vless') {
      return {
        protocol: 'vless',
        host,
        port,
        uuid,
        tls,
        ...(tls && serverName.trim() ? { serverName: serverName.trim() } : {}),
        transport,
        ...(transport === 'ws' && wsPath.trim() ? { wsPath: wsPath.trim() } : {}),
        ...(trimmedName ? { name: trimmedName } : {}),
      };
    }
    return {
      protocol: 'hysteria2',
      host,
      port,
      password,
      ...(serverName.trim() ? { serverName: serverName.trim() } : {}),
      insecure,
      ...(trimmedName ? { name: trimmedName } : {}),
    };
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const trimmedName = nameInput.trim();
      if (mode === 'create') {
        let validatedUri: string;
        if (inputMode === 'paste') {
          const check = validateSingleNodeUri(uriInput);
          if (!check.ok) {
            throw new Error(check.error);
          }
          validatedUri = check.uri;
        } else {
          const built = buildCustomNodeUri(buildCurrentFormInput());
          if (!built.ok) {
            throw new Error(built.error);
          }
          validatedUri = built.uri;
        }
        return createCustomNode({
          ...(trimmedName ? { name: trimmedName } : {}),
          uri: validatedUri,
          enabled,
        });
      }

      if (!node) throw new Error('Node not selected');

      const wantsUriUpdate = inputMode === 'paste' ? uriInput.trim().length > 0 : manualTouched;

      let nextUri: string | undefined;
      if (wantsUriUpdate) {
        if (inputMode === 'paste') {
          const check = validateSingleNodeUri(uriInput);
          if (!check.ok) {
            throw new Error(check.error);
          }
          nextUri = check.uri;
        } else {
          const built = buildCustomNodeUri(buildCurrentFormInput());
          if (!built.ok) {
            throw new Error(built.error);
          }
          nextUri = built.uri;
        }
      }

      return updateCustomNode(node.id, {
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(nextUri ? { uri: nextUri } : {}),
        enabled,
      });
    },
    onSuccess: async () => {
      resetSensitiveState();
      await onSaved();
      onOpenChange(false);
      notify({
        title: mode === 'create' ? t('nodes.customCreatedToast') : t('nodes.customUpdatedToast'),
        variant: 'success',
      });
    },
    onError: (error) => {
      if (error instanceof Error && !(error.name === 'ApiClientError')) {
        setFormError(error.message);
        return;
      }
      const message = formatApiError(error, locale);
      setFormError(message);
      notify({ title: message, variant: 'danger' });
    },
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (inTelegram || saveMutation.isPending) return;
    setFormError(null);
    saveMutation.mutate();
  };

  const hasPendingUriChange = mode === 'edit' && (inputMode === 'paste' ? uriInput.trim().length > 0 : manualTouched);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          resetSensitiveState();
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent data-testid="custom-node-form-dialog" className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{mode === 'create' ? t('nodes.formCreateTitle') : t('nodes.formEditTitle')}</DialogTitle>
          <DialogDescription>
            {mode === 'create' ? t('nodes.formCreateDesc') : t('nodes.formEditDesc')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {/* Mode Switch */}
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t('nodes.formModePaste')}>
            <Button
              type="button"
              size="sm"
              variant={inputMode === 'paste' ? 'primary' : 'outline'}
              role="tab"
              aria-selected={inputMode === 'paste'}
              data-testid="custom-node-mode-paste"
              onClick={() => {
                setInputMode('paste');
                setFormError(null);
              }}
            >
              {t('nodes.formModePaste')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={inputMode === 'manual' ? 'primary' : 'outline'}
              role="tab"
              aria-selected={inputMode === 'manual'}
              data-testid="custom-node-mode-manual"
              onClick={() => {
                setInputMode('manual');
                setFormError(null);
              }}
            >
              {t('nodes.formModeManual')}
            </Button>
          </div>

          {/* Name & Enabled */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="custom-node-name" className="text-xs font-medium text-text">
                {t('nodes.formNameLabel')}
              </label>
              <Input
                id="custom-node-name"
                data-testid="custom-node-name-input"
                value={nameInput}
                disabled={inTelegram || saveMutation.isPending}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={t('nodes.formNamePlaceholder')}
              />
            </div>

            <div className="flex items-end justify-between rounded-[var(--radius-md)] border border-border bg-surface-muted/40 px-3 py-2">
              <label htmlFor="custom-node-enabled" className="text-xs font-medium text-text">
                {t('nodes.formEnabledLabel')}
              </label>
              <Switch
                id="custom-node-enabled"
                checked={enabled}
                disabled={inTelegram || saveMutation.isPending}
                data-testid="custom-node-enabled-switch"
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          {/* Edit mode credential notice & on-demand reveal */}
          {mode === 'edit' && node ? (
            <div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted/50 p-3 text-xs">
              <div className="flex items-start gap-2 text-text-muted">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span>{t('nodes.formEditUriHint')}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!inTelegram && !revealedInForm ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={revealing || saveMutation.isPending}
                    data-testid="custom-node-form-reveal-btn"
                    onClick={() => void handleRevealFill()}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>{revealing ? t('nodes.customRevealing') : t('nodes.formRevealFillBtn')}</span>
                  </Button>
                ) : null}
                {hasPendingUriChange ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="custom-node-form-keep-existing-btn"
                    onClick={resetSensitiveState}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{t('nodes.formKeepExistingBtn')}</span>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Paste URI mode */}
          {inputMode === 'paste' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="custom-node-uri" className="text-xs font-medium text-text">
                {t('nodes.formUriLabel')}
              </label>
              <Input
                id="custom-node-uri"
                type={revealedInForm ? 'text' : 'password'}
                autoComplete="new-password"
                data-testid="custom-node-uri-input"
                value={uriInput}
                disabled={inTelegram || saveMutation.isPending}
                onChange={(e) => {
                  setUriInput(e.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder={t('nodes.formUriPlaceholder')}
              />
            </div>
          ) : (
            /* Manual form mode */
            <div className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-surface-muted/30 p-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="custom-node-protocol" className="text-xs font-medium text-text">
                  {t('nodes.formProtocolLabel')}
                </label>
                <select
                  id="custom-node-protocol"
                  data-testid="custom-node-protocol-select"
                  className={selectClassName}
                  value={protocol}
                  disabled={inTelegram || saveMutation.isPending}
                  onChange={(e) => {
                    setProtocol(e.target.value as CustomNodeFormProtocol);
                    setManualTouched(true);
                    setFormError(null);
                  }}
                >
                  {CUSTOM_NODE_FORM_PROTOCOLS.map((proto) => (
                    <option key={proto} value={proto}>
                      {proto.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <label htmlFor="custom-node-host" className="text-xs font-medium text-text">
                    {t('nodes.formHostLabel')}
                  </label>
                  <Input
                    id="custom-node-host"
                    data-testid="custom-node-host-input"
                    value={host}
                    disabled={inTelegram || saveMutation.isPending}
                    onChange={(e) => {
                      setHost(e.target.value);
                      setManualTouched(true);
                      if (formError) setFormError(null);
                    }}
                    placeholder={t('nodes.formHostPlaceholder')}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="custom-node-port" className="text-xs font-medium text-text">
                    {t('nodes.formPortLabel')}
                  </label>
                  <Input
                    id="custom-node-port"
                    type="number"
                    min={1}
                    max={65535}
                    data-testid="custom-node-port-input"
                    value={port}
                    disabled={inTelegram || saveMutation.isPending}
                    onChange={(e) => {
                      setPort(e.target.value);
                      setManualTouched(true);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
              </div>

              {protocol === 'ss' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="custom-node-cipher" className="text-xs font-medium text-text">
                      {t('nodes.formCipherLabel')}
                    </label>
                    <select
                      id="custom-node-cipher"
                      data-testid="custom-node-cipher-select"
                      className={selectClassName}
                      value={cipher}
                      disabled={inTelegram || saveMutation.isPending}
                      onChange={(e) => {
                        setCipher(e.target.value);
                        setManualTouched(true);
                      }}
                    >
                      {SS_CIPHER_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="custom-node-ss-password" className="text-xs font-medium text-text">
                      {t('nodes.formPasswordLabel')}
                    </label>
                    <Input
                      id="custom-node-ss-password"
                      type={revealedInForm ? 'text' : 'password'}
                      autoComplete="new-password"
                      data-testid="custom-node-password-input"
                      value={password}
                      disabled={inTelegram || saveMutation.isPending}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setManualTouched(true);
                        if (formError) setFormError(null);
                      }}
                      placeholder={mode === 'edit' ? t('nodes.formPasswordEditPlaceholder') : ''}
                    />
                  </div>
                </div>
              ) : null}

              {protocol === 'vless' ? (
                <>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="custom-node-uuid" className="text-xs font-medium text-text">
                      {t('nodes.formUuidLabel')}
                    </label>
                    <Input
                      id="custom-node-uuid"
                      type={revealedInForm ? 'text' : 'password'}
                      autoComplete="new-password"
                      data-testid="custom-node-uuid-input"
                      value={uuid}
                      disabled={inTelegram || saveMutation.isPending}
                      onChange={(e) => {
                        setUuid(e.target.value);
                        setManualTouched(true);
                        if (formError) setFormError(null);
                      }}
                      placeholder={
                        mode === 'edit' ? t('nodes.formUuidEditPlaceholder') : '00000000-0000-0000-0000-000000000000'
                      }
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border bg-surface px-3 py-2">
                      <label htmlFor="custom-node-tls" className="text-xs font-medium text-text">
                        {t('nodes.formTlsLabel')}
                      </label>
                      <Switch
                        id="custom-node-tls"
                        checked={tls}
                        disabled={inTelegram || saveMutation.isPending}
                        data-testid="custom-node-tls-switch"
                        onCheckedChange={(checked) => {
                          setTls(checked);
                          setManualTouched(true);
                        }}
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-node-transport" className="text-xs font-medium text-text">
                        {t('nodes.formTransportLabel')}
                      </label>
                      <select
                        id="custom-node-transport"
                        data-testid="custom-node-transport-select"
                        className={selectClassName}
                        value={transport}
                        disabled={inTelegram || saveMutation.isPending}
                        onChange={(e) => {
                          setTransport(e.target.value as 'tcp' | 'ws');
                          setManualTouched(true);
                        }}
                      >
                        <option value="tcp">TCP</option>
                        <option value="ws">WebSocket (ws)</option>
                      </select>
                    </div>
                  </div>

                  {tls ? (
                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-node-vless-sni" className="text-xs font-medium text-text">
                        {t('nodes.formSniLabel')}
                      </label>
                      <Input
                        id="custom-node-vless-sni"
                        data-testid="custom-node-sni-input"
                        value={serverName}
                        disabled={inTelegram || saveMutation.isPending}
                        onChange={(e) => {
                          setServerName(e.target.value);
                          setManualTouched(true);
                        }}
                      />
                    </div>
                  ) : null}

                  {transport === 'ws' ? (
                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-node-wspath" className="text-xs font-medium text-text">
                        {t('nodes.formWsPathLabel')}
                      </label>
                      <Input
                        id="custom-node-wspath"
                        data-testid="custom-node-wspath-input"
                        value={wsPath}
                        disabled={inTelegram || saveMutation.isPending}
                        onChange={(e) => {
                          setWsPath(e.target.value);
                          setManualTouched(true);
                        }}
                        placeholder="/ws"
                      />
                    </div>
                  ) : null}
                </>
              ) : null}

              {protocol === 'hysteria2' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-node-hy2-password" className="text-xs font-medium text-text">
                        {t('nodes.formPasswordLabel')}
                      </label>
                      <Input
                        id="custom-node-hy2-password"
                        type={revealedInForm ? 'text' : 'password'}
                        autoComplete="new-password"
                        data-testid="custom-node-password-input"
                        value={password}
                        disabled={inTelegram || saveMutation.isPending}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setManualTouched(true);
                          if (formError) setFormError(null);
                        }}
                        placeholder={mode === 'edit' ? t('nodes.formPasswordEditPlaceholder') : ''}
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-node-hy2-sni" className="text-xs font-medium text-text">
                        {t('nodes.formSniLabel')}
                      </label>
                      <Input
                        id="custom-node-hy2-sni"
                        data-testid="custom-node-sni-input"
                        value={serverName}
                        disabled={inTelegram || saveMutation.isPending}
                        onChange={(e) => {
                          setServerName(e.target.value);
                          setManualTouched(true);
                        }}
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-text-muted">
                    <input
                      type="checkbox"
                      checked={insecure}
                      disabled={inTelegram || saveMutation.isPending}
                      data-testid="custom-node-insecure-checkbox"
                      onChange={(e) => {
                        setInsecure(e.target.checked);
                        setManualTouched(true);
                      }}
                      className="h-3.5 w-3.5 rounded border-border accent-primary"
                    />
                    <span>{t('nodes.formInsecureLabel')}</span>
                  </label>
                </>
              ) : null}
            </div>
          )}

          {formError ? (
            <div
              role="alert"
              data-testid="custom-node-form-error"
              className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"
            >
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{formError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saveMutation.isPending}
              onClick={() => {
                resetSensitiveState();
                onOpenChange(false);
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={inTelegram || saveMutation.isPending} data-testid="custom-node-form-submit">
              {saveMutation.isPending ? t('common.loading') : t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
