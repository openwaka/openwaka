"use client";

import * as React from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SecretField } from "@/components/connector-shared";
import type { OAuthApplicationSettings } from "@/lib/api/catalog-connection";
import { removeConnectorOAuthApplication, saveConnectorOAuthApplication } from "@/lib/api/real-client";
import { normalizeOAuthFields, type CatalogClientConfigField } from "@/lib/connector-connect-mode";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { initialOAuthScopes, maskedOAuthSecret, requiredOAuthScopes, toggleOAuthScope, validOAuthScopeSelection } from "@/lib/connector-oauth-scopes";

function initialFields(fields: CatalogClientConfigField[]): Record<string, string> {
  return Object.fromEntries(fields.map(({ key, secret, defaultValue }) => [
    key, secret ? "" : Array.isArray(defaultValue) ? defaultValue.join("\n") : defaultValue ?? "",
  ]));
}

export function ConnectorOAuthSettings({ organizationId, service, settings, onSaved, onRefresh }: {
  organizationId: string | null;
  service: string;
  settings: OAuthApplicationSettings;
  onSaved: (connect: boolean) => void;
  onRefresh?: () => void;
}) {
  const { t } = useLocale();
  const [custom, setCustom] = React.useState(false);
  const [clientId, setClientId] = React.useState("");
  const [clientSecret, setClientSecret] = React.useState("");
  const [fields, setFields] = React.useState(() => initialFields(settings.clientConfigFields));
  const [scopes, setScopes] = React.useState(() => initialOAuthScopes(settings.scopeOptions));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<TranslationKey | { key: TranslationKey; field: string } | null>(null);
  const [replacing, setReplacing] = React.useState(false);
  const [removedSettings, setRemovedSettings] = React.useState<OAuthApplicationSettings | null>(null);
  const [confirmingRemove, setConfirmingRemove] = React.useState(false);
  const options = settings.scopeOptions;
  const required = new Set(requiredOAuthScopes(options));
  const configured = settings.configured && removedSettings !== settings;
  if (settings.unavailable) return null;

  const alert = error ? <p role="alert" className="text-sm text-destructive">
    {typeof error === "string" ? t(error) : t(error.key, { field: error.field })}
  </p> : null;

  function resetForm() {
    setClientId("");
    setClientSecret("");
    setFields(initialFields(settings.clientConfigFields));
    setScopes(initialOAuthScopes(options));
    setCustom(false);
    setReplacing(false);
    setError(null);
  }

  async function remove() {
    if (!organizationId || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await removeConnectorOAuthApplication(organizationId, service);
      if (result.status !== 200) {
        if (result.status === 404) { setRemovedSettings(settings); onRefresh?.(); }
        setError(errorCopyKey(result.body?.error ?? { status: result.status }));
        return;
      }
      resetForm();
      setRemovedSettings(null);
      toast.success(t("connectorOAuthRemoved"));
      onSaved(false);
    } catch { setError("connectorOAuthSaveError"); }
    finally { setSaving(false); setConfirmingRemove(false); }
  }

  if (configured && !replacing) return (
    <div className="space-y-3 border border-border p-5">
      <p className="flex items-center gap-2 text-sm font-medium"><Check className="size-4" />{t("connectorOAuthSaved")}</p>
      <p className="text-sm text-muted-foreground">{t("connectorOAuthSavedHelp")}</p>
      {confirmingRemove ? (
        <div role="status" className="space-y-3">
          <p className="text-sm">{t("connectorOAuthRemoveConfirm")}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => setConfirmingRemove(false)}>{t("cancel")}</Button>
            <Button type="button" variant="destructive" disabled={saving} autoFocus onClick={() => { void remove(); }}>{t("connectorOAuthRemoveConfirmBtn")}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onSaved(true)}>{t("connectorAddAccount")}</Button>
          {settings.configurable ? <Button variant="outline" onClick={() => { setReplacing(true); setError(null); }}>{t("connectorOAuthReplace")}</Button> : null}
          <Button variant="destructive" onClick={() => { setConfirmingRemove(true); setError(null); }}>{t("connectorOAuthRemove")}</Button>
        </div>
      )}
      {alert}
    </div>
  );
  if (!settings.configurable) return <p className="text-sm text-muted-foreground">{t("connectorOAuthUnsupported")}</p>;
  const fallback = settings.deploymentAvailable || settings.systemAvailable;
  if (fallback && !custom && !replacing) return (
    <div className="space-y-4 border border-border p-5">
      <p className="text-sm">{t(settings.deploymentAvailable ? "connectorOAuthDeployment" : "connectorOAuthSystem")}</p>
      <Button variant="outline" onClick={() => setCustom(true)}>{t("connectorOAuthUseCustom")}</Button>
    </div>
  );

  async function save(connect: boolean) {
    if (!organizationId || saving) return;
    if (!clientId.trim() || !clientSecret.trim()) { setError("connectorOAuthMissing"); return; }
    if (maskedOAuthSecret(clientSecret.trim())) { setError("connectorOAuthSecretMasked"); return; }
    const input: Record<"extra" | "secretExtra", Record<string, unknown>> = { extra: {}, secretExtra: {} };
    for (const field of settings.clientConfigFields) {
      const value = fields[field.key] ?? "";
      input[field.location][field.key] = field.inputType === "string_array" ? value.split(/\r?\n/) : value;
    }
    const normalized = normalizeOAuthFields(settings.clientConfigFields, input);
    if (!normalized.ok) {
      const key = normalized.error === "oauth_client_secret_masked" ? "connectorOAuthFieldMasked" : "connectorOAuthFieldInvalid";
      setError(normalized.field ? { key, field: normalized.field.label || normalized.field.key } : "errorInvalidInput");
      return;
    }
    if (!validOAuthScopeSelection(options, scopes)) { setError("connectorOAuthScopesInvalid"); return; }
    const replace = replacing && configured;
    setSaving(true);
    setError(null);
    try {
      const result = await saveConnectorOAuthApplication(organizationId, service, { clientId, clientSecret, scopes, ...normalized.values }, replace);
      if (result.status !== 200) {
        if (replace) {
          if (result.status === 404) setRemovedSettings(settings);
          onRefresh?.();
        }
        setError(errorCopyKey(result.body?.error ?? { status: result.status }));
        return;
      }
      resetForm();
      setRemovedSettings(null);
      toast.success(t("connectorOAuthSaved"));
      onSaved(connect);
    } catch {
      if (replace) onRefresh?.();
      setError("connectorOAuthSaveError");
    }
    finally { setSaving(false); }
  }

  return (
    <form className="max-w-xl space-y-6" aria-label={t("connectorConnectionSettings")} onSubmit={(event) => { event.preventDefault(); void save(true); }}>
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t("connectorOAuthSetupIntro")}</p>
        {settings.registrationUrl ? <a href={settings.registrationUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline">{t("connectorOAuthRegisterApp")}<ExternalLink className="size-3.5" /></a> : null}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="oauth-callback" className="text-sm font-medium">{t("connectorOAuthCallback")}</label>
        <div className="flex gap-2">
          <Input id="oauth-callback" readOnly value={settings.callbackUrl} className="min-w-0" />
          <Button type="button" variant="outline" size="icon" aria-label={t("connectorOAuthCopyCallback")} onClick={() => { void navigator.clipboard.writeText(settings.callbackUrl).then(() => toast.success(t("connectorOAuthCopied")), () => toast.error(t("connectorOAuthCopyFailed"))); }}><Copy className="size-4" /></Button>
        </div>
      </div>
      <SecretField id="oauth-client-id" label="Client ID" required secret={false} value={clientId} onChange={(value) => { setClientId(value); setError(null); }} />
      <SecretField id="oauth-client-secret" label="Client Secret" required secret value={clientSecret} onChange={(value) => { setClientSecret(value); setError(null); }} />
      {settings.clientConfigFields.map((field) => (
        <SecretField
          key={field.key}
          id={`oauth-field-${field.key}`}
          label={`${field.label || field.key} (${t(field.required ? "connectorOAuthScopeRequired" : "connectorOAuthOptional")})`}
          help={field.description}
          placeholder={field.placeholder ?? (field.inputType === "string_array" ? t("connectorOAuthOnePerLine") : undefined)}
          required={field.required}
          secret={field.secret}
          multiline={field.inputType === "textarea" || field.inputType === "json" || field.inputType === "string_array"}
          value={fields[field.key] ?? ""}
          onChange={(value) => { setFields((current) => ({ ...current, [field.key]: value })); setError(null); }}
        />
      ))}
      {options.length > 0 ? <fieldset className="min-w-0 space-y-3" disabled={saving}>
        <legend className="mb-3 text-sm font-medium">{t("connectorOAuthScopes")}</legend>
        <div className="flex items-start justify-between gap-4 text-xs text-muted-foreground">
          <p>{t("connectorOAuthScopesHelp")}</p>
          <span className="shrink-0 tabular-nums" aria-live="polite">{t("connectorOAuthScopesSelected", { count: scopes.length })}</span>
        </div>
        <div className="divide-y divide-border border-y border-border">
          {options.map((option) => (
            <label key={option.id} className="flex cursor-pointer items-start gap-3 py-3.5 has-disabled:cursor-default">
              <input type="checkbox" value={option.id} className="mt-0.5 size-4 shrink-0 accent-primary" checked={scopes.includes(option.id)} disabled={required.has(option.id)}
                onChange={(event) => { setScopes((current) => toggleOAuthScope(options, current, option.id, event.target.checked)); setError(null); }} />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {option.label === option.id ? <code className="break-all text-sm">{option.id}</code> : <span className="text-sm font-medium">{option.label}</span>}
                  {required.has(option.id) ? <span className="text-xs text-muted-foreground">{t("connectorOAuthScopeRequired")}</span> : null}
                  {option.risk === "destructive" ? <span className="text-xs text-destructive">{t("connectorOAuthScopeDestructive")}</span> : null}
                </span>
                {option.description ? <span className="block text-xs leading-relaxed text-muted-foreground">{option.description}</span> : null}
                {option.label !== option.id ? <code className="block break-all text-[11px] text-muted-foreground">{option.id}</code> : null}
                {option.requires.length > 0 ? <span className="block text-xs text-muted-foreground">{t("connectorOAuthScopeRequires", { names: option.requires.map((id) => options.find((item) => item.id === id)?.label ?? id).join(", ") })}</span> : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset> : service === "attio" ? <p className="text-sm text-muted-foreground">{t("connectorOAuthAttioScopesHelp")}</p> : null}
      {replacing && configured ? <p className="text-xs text-muted-foreground">{t("connectorOAuthReplaceHelp")}</p> : null}
      {alert}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>{t(saving ? "connectorOAuthSaving" : "connectorOAuthSaveConnect")}</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={() => { void save(false); }}>{t("connectorOAuthSaveOnly")}</Button>
        {configured || fallback ? <Button type="button" variant="ghost" disabled={saving} onClick={resetForm}>{t("cancel")}</Button> : null}
      </div>
    </form>
  );
}
