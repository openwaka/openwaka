import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "nsh-ui";

import type { ConnectorAccount } from "../../../packages/protocol/src/api";
import { AskPanel } from "./ask-colleague";
import { blockedText, ConnectFields, type ConnectorsState } from "./connectors";
import { taskText, type Jobs, type OpenJob } from "./jobs";
import { dayText, FormPanel, named, Nothing, Section, small, WaitingRows } from "./places-ui";
import { Logo } from "./services";
import { openLink, webPage } from "./session";
import { Card, Chip, Cta, dense, divided, Page, PageHeader, ROW, TextButton, Trouble } from "./ui";

/** Who can use an account, in the order of the page. One shared with a department is listed with the shared ones, as in the console. */
const SCOPES = ["team", "shared", "personal"] as const;
const DOT = { active: "bg-success-dot", reconnecting: "bg-muted-foreground", expired: "bg-destructive" };

function Account(props: { state: ConnectorsState; account: ConnectorAccount; first: boolean }) {
  const { busy, waiting, reconnect, disconnect } = props.state;
  const about = () => {
    const { status, sharedBy, addedBy, addedAt } = props.account;
    if (waiting()?.connectionId === props.account.id) return t("apps.in_browser");
    if (status !== "active") return t(status === "expired" ? "connectors.expired" : "connectors.reconnecting");
    if (sharedBy) return t("connectors.shared_by", { name: sharedBy.name });
    return addedBy ? t("connectors.added_by", { name: addedBy.name, day: dayText(addedAt) }) : t("connectors.added", { day: dayText(addedAt) });
  };
  return (
    <View testID="account" class={`${dense() ? ROW : "min-h-[70px]"} flex-row items-center gap-3.5 py-3 pl-5 pr-3 ${divided(props.first ? 0 : 1)}`}>
      <View class={`h-2 w-2 rounded-full ${DOT[props.account.status]}`} />
      <View class="min-w-0 shrink flex-1">
        <Text class={`truncate text-foreground ${named()}`}>{props.account.label}</Text>
        <Text accessibilityLiveRegion="polite" class={`${small()} ${props.account.status === "expired" ? "text-destructive" : "text-muted-foreground"}`}>{about()}</Text>
      </View>
      <If when={props.account.canManage}>
        <If when={props.account.status === "expired"}><Chip label={t("connectors.reconnect")} about={props.account.label} disabled={busy()} onPress={() => reconnect(props.account)} /></If>
        <Button variant="ghost" size="sm" accessibilityLabel={`${t("apps.unlink")} ${props.account.label}`} disabled={busy()} onPress={() => void disconnect(props.account)}>{t("apps.unlink")}</Button>
      </If>
    </View>
  );
}

/** One service: what Setall sends the member from it, and its accounts by who can use them. Without `jobs` it says nothing of the updates. */
export function ServicePage(props: { state: ConnectorsState; asked: string[]; onAsked: (service: string) => void; onBack: () => void; jobs?: Jobs; onJob?: (job: OpenJob) => void }) {
  const { state } = props;
  state.watch();
  const asking = signal(false);
  const service = () => state.open();
  const accounts = (scope: typeof SCOPES[number]) => state.detail()?.accounts.filter(({ accessScope }) => (accessScope === "department" ? "shared" : accessScope) === scope) ?? [];
  const updates = () => props.jobs?.list()?.mine.filter((job) => job.service === service()?.service && job.task?.schedule) ?? [];
  const again = () => { const current = service(); if (current) void state.loadDetail(current); };
  const trouble = () => state.fault() && t(`connectors.fault_${state.fault()!}`);
  return (
    <Page testID="service" back={{ label: t("tools.title"), onPress: props.onBack }}>
      <View class="flex-row items-center gap-4 pt-3">
        <View accessibilityElementsHidden class="h-12 w-12 items-center justify-center"><Logo bare service={service()?.service ?? ""} url={service()?.iconUrl} name={service()?.displayName} size={48} /></View>
        <View class="min-w-0 flex-1">
          <PageHeader title={service()?.displayName ?? ""}>
            <If when={state.detail() && state.methods().length}><Button icon="plus" disabled={state.busy()} onPress={state.add}>{state.detail()?.accounts.length ? t("connectors.add") : t("connectors.connect", { name: service()?.displayName ?? "" })}</Button></If>
          </PageHeader>
          <If when={service()?.description}>{(about) => <Text class={`text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{about()}</Text>}</If>
        </View>
      </View>
      <If when={updates().length}>
        <Section title={t("connectors.updates")} testID="service-updates">
          <Card>
            <Each of={updates()} key={(job) => job.id}>
              {(job, index) => (
                <View class={`${dense() ? ROW : "min-h-[70px]"} flex-row items-center gap-3.5 px-5 py-3 ${divided(index())}`}>
                  <View class="min-w-0 shrink flex-1">
                    <Text class={`truncate text-foreground ${named()}`}>{job().title}</Text>
                    <Text class={`text-muted-foreground ${small()}`}>{taskText(job().task!)}</Text>
                  </View>
                  <If when={props.onJob}>{(open) => <Chip label={t("connectors.change")} about={job().title} onPress={() => open()(job())} />}</If>
                </View>
              )}
            </Each>
          </Card>
        </Section>
      </If>
      <If when={!state.form()}><Trouble class="pt-4" text={trouble()} /></If>
      <If when={state.detail()} else={<View class="pt-8"><If when={state.failed()} else={<WaitingRows rows={2} />}><Nothing text={t("common.load_failed")} onRetry={again} /></If></View>}>
        {(detail) => (
          <>
            <If when={blockedText(state)}>
              {(text) => (
                <View class="flex-row flex-wrap items-center gap-3 pt-6">
                  <Text class={`shrink text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{text()}</Text>
                  <If when={detail().canManage && detail().service.modes.includes("setup_required")}><Chip label={t("connectors.console")} onPress={() => openLink(webPage(`/connector/${service()?.service ?? ""}`))} /></If>
                </View>
              )}
            </If>
            <If when={!detail().accounts.length}>
              <View class="gap-4 pt-7">
                <Nothing text={t("connectors.no_accounts")} />
                <View class="items-center"><TextButton label={t(props.asked.includes(service()?.service ?? "") ? "ask.again" : "ask.someone")} onPress={() => asking.set(true)} /></View>
              </View>
            </If>
            <Each of={SCOPES.filter((scope) => accounts(scope).length)} key={(scope) => scope}>
              {(scope) => (
                <Section title={t(`connectors.of_${scope()}`)}>
                  <Card><Each of={accounts(scope())} key={(account) => account.id}>{(account, index) => <Account state={state} account={account()} first={!index()} />}</Each></Card>
                </Section>
              )}
            </Each>
          </>
        )}
      </If>
      <FormPanel
        open={state.form() !== null}
        testID="connect"
        size={448}
        title={t("connectors.connect", { name: service()?.displayName ?? "" })}
        note={state.form()?.account ? undefined : t("connectors.who")}
        onClose={state.clear}
        foot={
          <>
            <Cta look="quiet" label={t("common.cancel")} onPress={state.clear} />
            <Cta label={t(state.waiting() ? "connectors.open_again" : state.method() === "oauth" ? "update.continue" : "apps.connect")} busy={state.busy()} disabled={!state.ready()} onPress={() => void state.connect()} />
          </>
        }
      >
        <If when={state.form()}>{(form) => <ConnectFields state={state} account={form().account} />}</If>
        <If when={state.waiting()}><Text accessibilityLiveRegion="polite" class={`text-muted-foreground ${small()}`}>{t("apps.in_browser")}</Text></If>
        <Trouble text={trouble()} />
      </FormPanel>
      <AskPanel open={asking()} service={service()?.service ?? ""} name={service()?.displayName ?? ""} onAsked={() => props.onAsked(service()?.service ?? "")} onClose={() => asking.set(false)} />
    </Page>
  );
}
