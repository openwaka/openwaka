import { batch, Image, Scroll, signal, Text, View } from "nsh";
import { AlertDialog, Checkbox } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { InviteLink, MemberList, SlackPerson } from "../../../packages/protocol/src/api";
import slackLogo from "../assets/slack.svg";
import teamsLogo from "../assets/teams.svg";
import whatsappLogo from "../assets/whatsapp.svg";
import { peopleText, type People } from "./people";
import { Act, Box, dateText, Entry, Modal, Nothing, PlacePage, Search, Segments, Skeleton } from "./places-ui";
import { api, get, isAdmin, me, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { divided, Face, Icon, onOpening, Trouble, type Back } from "./ui";

type Member = MemberList["members"][number];
/** `GET /api/auth/organization/list-invitations`, for admins: invitations by email, answered ones too. */
type EmailInvite = { id: string; email: string; status: string; expiresAt: string };

/** The apps whose people have no email address here, by the domain that stands in for it (packages/db/src/placeholder-email.ts). */
const APPS = [
  { domain: "@slack.invalid", name: "Slack", logo: slackLogo },
  { domain: "@teams.invalid", name: "Microsoft Teams", logo: teamsLogo },
  { domain: "@whatsapp.invalid", name: "WhatsApp", logo: whatsappLogo },
];
/** The app that a member uses Waka in, as far as their account says. */
const cameFrom = ({ user }: Member) => APPS.find(({ domain }) => user.email.toLowerCase().endsWith(domain)) ?? null;

/** One request invites one address, and the server takes a limited number a day. */
const MAX_EMAILS = 20;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
function readEmails(text: string) {
  const parts = [...new Set(text.toLowerCase().split(/[\s,;，；]+/).filter(Boolean))];
  return { emails: parts.filter((part) => EMAIL.test(part)), wrong: parts.filter((part) => !EMAIL.test(part)) };
}

async function readInvites(): Promise<EmailInvite[] | null> {
  if (!isAdmin()) return [];
  const list = await get<EmailInvite[]>(`/api/auth/organization/list-invitations?organizationId=${me()?.orgId ?? ""}`).catch(() => null);
  return list?.filter(({ status }) => status === "pending") ?? null;
}

const matches = (query: string, ...words: string[]) => words.join(" ").toLowerCase().includes(query.trim().toLowerCase());

function MemberRow(props: { member: Member; first: boolean }) {
  const from = () => cameFrom(props.member);
  return (
    <View testID="member" class={`min-h-[70px] flex-row items-center gap-3.5 px-5 py-3 ${divided(props.first ? 0 : 1)}`}>
      <Face round name={props.member.user.name} image={props.member.user.image} size={32} />
      <View class="min-w-0 shrink flex-1">
        <Text class="truncate text-sm font-medium leading-5 text-foreground">{props.member.user.name}</Text>
        <Text class="truncate text-[13px] leading-5 text-muted-foreground">{from()?.name ?? props.member.user.email}</Text>
      </View>
      <Text class="w-20 text-sm text-foreground">{t(props.member.role === "admin" ? "people.admin" : "people.member")}</Text>
      <View class="w-10 items-center"><If when={from()}>{(app) => <Image src={app().logo} accessibilityLabel={t("people.uses", { app: app().name })} style={{ width: 18, height: 18 }} />}</If></View>
      <Text class="w-28 text-right text-[13px] text-muted-foreground">{dateText(props.member.createdAt)}</Text>
    </View>
  );
}

function InviteRow(props: { name: string; image?: string | null; about: string; first: boolean; action?: { label: string; disabled?: boolean; run: () => void } | null; done?: string | null }) {
  return (
    <View testID="invite-row" class={`min-h-[70px] flex-row items-center gap-3.5 py-3 pl-5 pr-3 ${divided(props.first ? 0 : 1)}`}>
      <Face round name={props.name} image={props.image} size={32} />
      <View class="min-w-0 shrink flex-1">
        <Text class="truncate text-sm font-medium leading-5 text-foreground">{props.name}</Text>
        <Text class="text-[13px] leading-5 text-muted-foreground">{props.about}</Text>
      </View>
      <If when={props.action} else={<If when={props.done}><Text class="pr-2 text-[13px] text-muted-foreground">{props.done}</Text></If>}>
        {(action) => <Act label={action().label} about={props.name} disabled={action().disabled} onPress={() => action().run()} />}
      </If>
    </View>
  );
}

/** Who is on the team and who is invited, for a wide window. `inviting` begins with the invitations open. */
export function MembersPage(props: { back?: Back | null; people: People; inviting?: boolean }) {
  const { people } = props;
  const tab = signal<"members" | "invites">("members");
  const query = signal("");
  const inviting = signal(Boolean(props.inviting) && isAdmin());
  const emails = signal<EmailInvite[] | null>(null);
  const emailsFailed = signal(false);
  const busy = signal(false);
  const failed = signal<string | null>(null);
  /** Those whom Waka has reminded from this page. */
  const reminded = signal<string[]>([]);

  async function loadEmails() {
    const list = await readInvites();
    batch(() => { if (list) emails.set(list); emailsFailed.set(!list); });
  }
  const load = () => { void people.load(); void loadEmails(); };
  load();

  const invited = () => people.at("invited");
  const count = () => invited().length + (emails()?.length ?? 0);
  const members = () => people.members()?.filter(({ user }) => matches(query(), user.name, user.email)) ?? [];
  const inSlack = () => invited().filter(({ name }) => matches(query(), name));
  const byEmail = () => emails()?.filter(({ email }) => matches(query(), email)) ?? [];
  const late = () => invited().filter(({ remindable }) => remindable);

  async function remind(some: SlackPerson[]) {
    batch(() => { busy.set(true); failed.set(null); });
    const ids = some.map(({ id }) => id);
    const result = await people.write(ids);
    batch(() => {
      busy.set(false);
      if (result.failed) failed.set(t("people.failed", { people: peopleText(result.failed) }));
      // Whoever it did not reach can still be reminded, which the list that was just read says.
      const open = late().map(({ id }) => id);
      reminded.update((all) => [...all, ...ids.filter((id) => !open.includes(id))]);
    });
    Haptics.notification(result.failed ? "error" : "success");
  }

  async function revoke({ id, email }: EmailInvite) {
    const { action } = await AlertDialog.show({
      title: t("people.revoke_title", { email }), description: t("people.revoke_body"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "revoke", label: t("people.revoke"), role: "destructive" }],
    });
    if (action !== "revoke") return;
    busy.set(true);
    const response = await api("/api/auth/organization/cancel-invitation", { method: "POST", body: { invitationId: id } }).catch(() => null);
    batch(() => { busy.set(false); failed.set(response?.ok ? null : t("people.revoke_failed")); });
    await loadEmails();
  }

  const until = ({ expiresAt }: EmailInvite) => new Date(expiresAt).getTime() > Date.now() ? t("people.expires", { date: dateText(expiresAt) }) : t("people.expired");
  return (
    <PlacePage testID="team" back={props.back} title={t("people.members")} actions={<If when={isAdmin()}><Act look="solid" label={t("people.invite_people")} onPress={() => inviting.set(true)} /></If>}>
      <View class="flex-row flex-wrap items-center justify-between gap-3 pb-4 pt-7">
        <If when={isAdmin()} else={<View />}>
          <Segments
            label={t("tools.show")}
            options={[{ value: "members", label: t("people.members"), count: people.members()?.length }, { value: "invites", label: t("people.invites"), count: people.members() ? count() : undefined }]}
            value={tab()}
            onChange={(next) => tab.set(next)}
          />
        </If>
        <Search testID="people-search" label={t("people.search")} value={query()} onChange={query.set} class="w-80 shrink" />
      </View>
      <Trouble class="pb-3 text-sm" text={failed()} />
      <If when={people.members()} else={<If when={people.failed()} else={<Skeleton rows={6} />}><Nothing text={t("common.load_failed")} onRetry={load} /></If>}>
        <If when={tab() === "members"} else={
          <View class="gap-3">
            <If when={late().length > 1 && !query().trim()}>
              <View class="flex-row items-center justify-between gap-3">
                <Text class="shrink text-[13px] leading-5 text-muted-foreground">{t("people.late", { people: peopleText(late().length) })}</Text>
                <Act label={t("people.remind_all")} disabled={busy()} onPress={() => void remind(late())} />
              </View>
            </If>
            <If when={inSlack().length + byEmail().length} else={<If when={!emailsFailed()}><Nothing text={t(query().trim() ? "people.no_match" : "people.no_invites")} /></If>}>
              <Box>
                <Each of={inSlack()} key={(person) => person.id}>
                  {(person, index) => (
                    <InviteRow
                      first={!index()} name={person().name} image={person().image} about={t("people.asked_slack")}
                      action={person().remindable ? { label: t("people.remind"), disabled: busy(), run: () => void remind([person()]) } : null}
                      done={reminded().includes(person().id) ? t("people.reminded") : null}
                    />
                  )}
                </Each>
                <Each of={byEmail()} key={(invite) => invite.id}>
                  {(invite, index) => <InviteRow first={!index() && !inSlack().length} name={invite().email} about={until(invite())} action={{ label: t("people.revoke"), disabled: busy(), run: () => void revoke(invite()) }} />}
                </Each>
              </Box>
            </If>
            <If when={emailsFailed()}><Nothing text={t("people.emails_failed")} onRetry={() => void loadEmails()} /></If>
          </View>
        }>
          <If when={members().length} else={<Nothing text={t("people.no_match")} />}>
            <Box><Each of={members()} key={(member) => member.id}>{(member, index) => <MemberRow member={member()} first={!index()} />}</Each></Box>
          </If>
        </If>
      </If>
      <InviteDialog open={inviting()} people={people} onClose={() => inviting.set(false)} onSent={() => { tab.set("invites"); void loadEmails(); }} />
    </PlacePage>
  );
}

type Way = "slack" | "email" | "link";

/** Invites from Slack, by email or with a link. Everyone in Slack is chosen at first, and the admin can leave people out. */
export function InviteDialog(props: { open: boolean; people: People; onClose: () => void; onSent: () => void }) {
  const { people } = props;
  /** Null until the admin chooses: Slack, where the team has it. */
  const picked = signal<Way | null>(null);
  const way = (): Way => picked() ?? (people.slack() ? "slack" : "email");
  /** Null until the admin chooses: everyone. */
  const chosen = signal<string[] | null>(null);
  const text = signal("");
  const busy = signal(false);
  const trouble = signal<string | null>(null);
  const token = signal<string | null | undefined>(undefined);
  onOpening(() => props.open, () => {
    batch(() => { picked.set(null); chosen.set(null); text.set(""); trouble.set(null); token.set(undefined); });
    void loadLink();
  });

  const fresh = () => people.at("new");
  const selected = () => fresh().filter(({ id }) => chosen()?.includes(id) ?? true);
  const everyone = () => selected().length === fresh().length;
  const flip = (id: string, on: boolean) => {
    Haptics.selection();
    const ids = selected().map((person) => person.id);
    chosen.set(on ? [...ids, id] : ids.filter((other) => other !== id));
  };

  /** Runs one request at a time. What `act` answers went wrong. */
  async function run(act: () => Promise<string | null>) {
    if (busy()) return;
    batch(() => { busy.set(true); trouble.set(null); });
    const wrong = await act().catch(() => t("common.save_failed"));
    batch(() => { busy.set(false); trouble.set(wrong); });
    Haptics.notification(wrong ? "error" : "success");
    return !wrong;
  }

  async function sendSlack() {
    const sent = await run(async () => {
      const result = await people.write(selected().map(({ id }) => id));
      return result.failed ? t("people.failed", { people: peopleText(result.failed) }) : null;
    });
    if (sent) { props.onClose(); props.onSent(); }
  }

  async function sendEmails() {
    const { emails, wrong } = readEmails(text());
    if (wrong.length) return trouble.set(t("people.wrong_emails", { emails: wrong.join(t("common.list")) }));
    if (emails.length > MAX_EMAILS) return trouble.set(t("people.too_many", { max: MAX_EMAILS }));
    const left: string[] = [];
    let limit = false;
    const sent = await run(async () => {
      for (const email of emails) {
        const response = limit ? null : await api("/api/auth/organization/invite-member", { method: "POST", body: { email, role: "member", organizationId: me()?.orgId } }).catch(() => null);
        if (response?.ok) continue;
        left.push(email);
        if (response && (await response.json().catch(() => null) as { code?: string } | null)?.code === "invite_daily_limit") limit = true;
      }
      return left.length ? t(limit ? "people.daily_limit" : "people.not_invited", { emails: left.join(t("common.list")) }) : null;
    });
    // Whoever got no invitation is still in the field, for another try.
    text.set(left.join("\n"));
    if (left.length < emails.length) props.onSent();
    if (sent) props.onClose();
  }

  const link = createCopy(() => serverUrl(`/join/${token() ?? ""}`));
  async function loadLink() {
    if (!isAdmin()) return;
    const current = await teamPath("invite-link").then((path) => get<InviteLink>(path)).catch(() => undefined);
    if (current) token.set(current.token);
    else trouble.set(t("common.load_failed"));
  }
  const setLink = (method: "POST" | "DELETE") => run(async () => {
    const response = await api(await teamPath("invite-link"), { method });
    if (!response.ok) return t("people.link_failed");
    link.copied.set(false);
    token.set((await response.json() as InviteLink).token);
    return null;
  });
  async function resetLink() {
    const { action } = await AlertDialog.show({
      title: t("people.link_reset_title"), description: t("people.link_reset_body"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "reset", label: t("people.link_reset"), role: "destructive" }],
    });
    if (action === "reset") await setLink("POST");
  }

  const foot = () => {
    if (way() === "link") return <Act label={t("common.done")} onPress={props.onClose} />;
    return (
      <>
        <Act label={t("common.cancel")} onPress={props.onClose} />
        <If when={way() === "slack"} else={<Act look="solid" label={t("people.send_emails")} disabled={busy() || !text().trim()} onPress={() => void sendEmails()} />}>
          <Act
            look="solid"
            label={everyone() && selected().length > 1 ? t("people.send_all", { count: selected().length }) : selected().length ? t("people.send", { people: peopleText(selected().length) }) : t("people.choose")}
            disabled={busy() || !selected().length}
            onPress={() => void sendSlack()}
          />
        </If>
      </>
    );
  };
  return (
    <Modal open={props.open} testID="invite-dialog" width={480} title={t("people.invite_people")} onClose={props.onClose} foot={foot()}>
      <Segments<Way>
        label={t("people.how")}
        options={[...(people.slack() ? [{ value: "slack" as const, label: t("people.from_slack") }] : []), { value: "email", label: t("signin.email") }, { value: "link", label: t("people.link") }]}
        value={way()}
        onChange={(next) => batch(() => { picked.set(next); trouble.set(null); })}
      />
      <If when={way() === "slack"}>
        <If when={fresh().length} else={<Nothing text={t("people.nobody")} />}>
          <View class="flex-row items-center justify-between gap-3">
            <Text class="text-sm font-medium text-foreground">{everyone() ? t("people.everyone", { people: peopleText(fresh().length) }) : peopleText(selected().length)}</Text>
            <Act look="link" label={t(selected().length ? "people.clear" : "people.select_all")} onPress={() => chosen.set(selected().length ? [] : null)} />
          </View>
          <View class="overflow-hidden rounded-xl border border-border">
            <Scroll style={{ maxHeight: 260 }} keyboardShouldPersistTaps="handled">
              <Each of={fresh()} key={(person) => person.id}>
                {(person, index) => {
                  const on = () => selected().some(({ id }) => id === person().id);
                  return (
                    <Checkbox
                      checked={on()}
                      disabled={busy()}
                      onChange={({ checked }) => flip(person().id, checked)}
                      class={`min-h-[52px] flex-row-reverse items-center gap-3 px-4 py-2 hover:bg-muted/60 ${divided(index())}`}
                      indicatorClass="h-[18px] w-[18px] items-center justify-center rounded-[5px] border border-muted-foreground/60 checked:border-primary checked:bg-primary"
                      indicator={<If when={on()}><Icon name="check" size={12} class="tint-white" /></If>}
                    >
                      <View class="min-w-0 shrink flex-1 flex-row items-center gap-3.5">
                        <Face round name={person().name} image={person().image} size={28} />
                        <Text class="shrink truncate text-sm font-medium text-foreground">{person().name}</Text>
                      </View>
                    </Checkbox>
                  );
                }}
              </Each>
            </Scroll>
          </View>
          <Text class="text-[13px] leading-5 text-muted-foreground">{t("people.on_behalf")}</Text>
        </If>
      </If>
      <If when={way() === "email"}>
        <Entry multiline label={t("people.emails")} placeholder="name@company.com, another@company.com" note={t("people.emails_about")} value={text()} disabled={busy()} onChange={text.set} />
      </If>
      <If when={way() === "link"}>
        <Text class="text-pretty text-[13px] leading-5 text-muted-foreground">{t("people.link_about")}</Text>
        <If when={token()} else={<If when={token() === null}><View class="items-start"><Act look="solid" label={t("people.link_create")} disabled={busy()} onPress={() => void setLink("POST")} /></View></If>}>
          <View class="gap-3">
            <View class="flex-row items-center gap-2">
              <View class="min-w-0 flex-1 rounded-lg border border-border bg-muted px-3 py-2"><Text class="select-text truncate text-sm text-foreground">{serverUrl(`/join/${token() ?? ""}`)}</Text></View>
              <Act look="solid" label={t(link.copied() ? "common.copied" : "common.copy_link")} onPress={link.copy} />
            </View>
            <View class="flex-row gap-2">
              <Act label={t("people.link_reset")} disabled={busy()} onPress={() => void resetLink()} />
              <Act look="plain" label={t("people.link_off")} disabled={busy()} onPress={() => void setLink("DELETE")} />
            </View>
          </View>
        </If>
      </If>
      <Trouble class="text-sm" text={trouble()} />
    </Modal>
  );
}
