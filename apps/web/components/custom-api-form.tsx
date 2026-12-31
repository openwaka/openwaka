"use client";

import { useState } from "react";
import { apiMethods, type CustomApiView } from "@/lib/custom-api";
import { sendJson } from "@/lib/api/real-client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { useDemo } from "@/lib/state";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type Auth = CustomApiView["authType"];
const authLabels = { bearer: "mcpAuthBearer", api_key_header: "connectorApiKeyLabel", basic: "apiBasic", api_key_query: "apiQueryKey", hmac: "HMAC" } as const;

export function CredentialFields({ auth, required = true }: { auth: Auth; required?: boolean }) {
  const { t } = useLocale();
  const label = auth === "basic" ? t("loginPasswordLabel") : auth === "hmac" ? t("apiSecret")
    : auth === "bearer" ? t("apiToken") : t("connectorApiKeyLabel");
  return <>
    {auth === "basic" && <label className="grid gap-1.5 font-medium">{t("apiUsername")}
      <Input name="username" required={required} autoComplete="off" /></label>}
    <label className="grid gap-1.5 font-medium">{label}
      <Input name="secret" type="password" required={required} maxLength={4096} autoComplete="new-password" /></label>
    {!required && <p className="text-[13px] text-muted-foreground">{t("apiKeep")}</p>}
  </>;
}

export function CustomApiDialog({
  api,
  canChooseScope = false,
  defaultScope = "team",
  onClose,
  onSaved,
}: {
  api?: CustomApiView;
  canChooseScope?: boolean;
  defaultScope?: "team" | "personal";
  onClose: () => void;
  onSaved: (saved: CustomApiView) => void;
}) {
  const { t } = useLocale();
  const { organizationId } = useDemo();
  const [scope, setScope] = useState<"team" | "personal">(api?.scope ?? defaultScope);
  const [auth, setAuth] = useState<Auth>(api?.authType ?? "bearer");
  const [methods, setMethods] = useState(api?.allowedMethods ?? ["GET"]);
  const [base, setBase] = useState(api?.baseUrl ?? "");
  const [header, setHeader] = useState(api?.authMeta.headerName ?? "X-API-Key");
  const [filled, setFilled] = useState<Record<string, string>>({ name: api?.name ?? "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const replacing = !!api?.connected && (auth !== api.authType || base !== api.baseUrl || (auth === "api_key_header" && header !== api.authMeta.headerName));
  const choices = new Set<Auth>(["bearer", "api_key_header", ...(api ? [api.authType] : [])]);
  const credentials = !api?.connected || replacing;
  const ready = [filled.name, base, ...(auth === "api_key_header" ? [header] : []), ...(credentials ? [filled.secret] : []), ...(credentials && auth === "basic" ? [filled.username] : [])]
    .every((value) => value?.trim()) && methods.length > 0;
  const authLabel = (type: Auth) => type === "hmac" ? "HMAC" : t(authLabels[type]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId || !ready || saving) return;
    setSaving(true);
    setError(undefined);
    const form = new FormData(event.currentTarget);
    const authMeta = auth === "api_key_header" ? { headerName: header } : auth === api?.authType ? api.authMeta : {};
    const { status, body } = await sendJson(`/api/orgs/${organizationId}/custom-apis${api ? "/" + api.id : ""}`, api ? "PATCH" : "POST", {
      name: form.get("name"), docsUrl: form.get("docs") || null, baseUrl: base, authType: auth, authMeta,
      allowedMethods: apiMethods.filter(method => methods.includes(method)),
      credentials: { secret: form.get("secret"), ...(auth === "basic" && { username: form.get("username") }) },
      ...(!api ? { scope } : {}),
    });
    setSaving(false);
    if (status === 200 || status === 201) onSaved(body.api as CustomApiView);
    else setError(body.error === "name_taken" ? "apiTaken" : body.error === "member_custom_tools_disabled" ? "mcpErrorPersonalDisabled" : status === 400 ? "apiInvalid" : "connectorErrorSave");
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t(api ? "apiEdit" : "apiAdd")}</DialogTitle>
        <DialogDescription>{t(scope === "personal" ? "apiReviewPersonal" : "apiReview")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={save} className="grid min-w-0 gap-4"
        onChange={({ target }) => { if (target instanceof HTMLInputElement && target.name) setFilled((all) => ({ ...all, [target.name]: target.value })); }}>
        <label className="grid gap-1.5 font-medium">{t("mcpName")}
          <Input name="name" defaultValue={api?.name} required maxLength={60} autoComplete="off" /></label>
        {!api && canChooseScope ? (
          <div className="grid gap-1.5">
            <label className="font-medium" htmlFor="api-scope">{t("connectorScopeLabel")}</label>
            <Select value={scope} onValueChange={value => { if (value) setScope(value === "personal" ? "personal" : "team"); }}>
              <SelectTrigger id="api-scope" className="w-full">
                <SelectValue>{t(scope === "personal" ? "customScopePersonal" : "customScopeTeam")}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectItem value="team">{t("customScopeTeam")}</SelectItem>
                <SelectItem value="personal">{t("customScopePersonal")}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[13px] text-muted-foreground">{t(scope === "personal" ? "customScopePersonalHint" : "customScopeTeamHint")}</p>
          </div>
        ) : !api && scope === "personal" ? (
          <p className="text-[13px] text-muted-foreground">{t("customPersonalDirectOnlyHint")}</p>
        ) : null}
        <div className="space-y-1.5">
          <label className="grid gap-1.5 font-medium">{t("apiBase")}
            <Input type="url" required placeholder="https://example.com/v1" value={base} onChange={e => setBase(e.target.value)} /></label>
          <p className="text-[13px] text-muted-foreground">{t("apiBaseHelp")}</p>
        </div>
        <fieldset className="min-w-0 space-y-2">
          <legend className="font-medium">{t("apiMethods")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {apiMethods.map(method => <label key={method} className="flex items-center gap-1.5 text-[13px]">
              <input type="checkbox" className="size-4 accent-primary" checked={methods.includes(method)}
                onChange={e => setMethods(e.target.checked ? [...methods, method] : methods.filter(m => m !== method))} />{method}
            </label>)}
          </div>
        </fieldset>
        <div className="grid gap-1.5">
          <label className="font-medium" htmlFor="api-auth">{t("mcpAuth")}</label>
          <Select value={auth} onValueChange={value => { if (value) { setAuth(value as Auth); setFilled(({ name }) => ({ name })); } }}>
            <SelectTrigger id="api-auth" className="w-full"><SelectValue>{authLabel(auth)}</SelectValue></SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {[...choices].map(type => <SelectItem key={type} value={type}>{authLabel(type)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {auth === "api_key_header" && <label className="grid gap-1.5 font-medium">{t("mcpHeaderName")}
          <Input required value={header} onChange={e => setHeader(e.target.value)} autoComplete="off" /></label>}
        {replacing && <p role="alert" className="text-[13px] text-destructive">{t("apiReplace")}</p>}
        <CredentialFields key={auth} auth={auth} required={credentials} />
        <label className="grid gap-1.5 font-medium">{t("apiDocs")}
          <Input name="docs" type="url" defaultValue={api?.docsUrl ?? ""} placeholder="https://" /></label>
        {error && <p role="alert" className="text-destructive">{t(error)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>{t("cancel")}</Button>
          <Button type="submit" disabled={saving || !ready}>{t("save")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
