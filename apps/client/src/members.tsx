import { batch, Image, Scroll, signal, Text, View } from "nsh";
import { TableCell as OwnCell } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button, Checkbox, Field, FieldDescription, FieldLabel, Input, InputGroup, InputGroupAddon, InputGroupButton, Table, TableBody, TableCell, TableRow, Textarea } from "nsh-ui";

import type { InviteLink, MemberList, SlackPerson } from "../../../packages/protocol/src/api";
import slackLogo from "../assets/slack.svg";
import teamsLogo from "../assets/teams.svg";
import whatsappLogo from "../assets/whatsapp.svg";
import { confirm } from "./confirm";
import { peopleText, type People } from "./people";
import { dateText, FormPanel, named, Nothing, small, Views, WaitingRows } from "./places-ui";
import { api, get, isAdmin, me, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { Card, Chip, Cta, dense, divided, Face, Filters, onOpening, Page, pageWidth, ROW, SearchField, TextButton, Trouble, type Back } from "./ui";

type Member = MemberList["members"][number];
/** `GET /api/auth/organization/list-invitations`, for admins: invitations by email, answered ones too. */
type EmailInvite = { id: string; email: string; role?: string; status: string; expiresAt: string };

/** The apps whose people have no email address here, by the domain that stands in for it (packages/db/src/placeholder-email.ts). */
const APPS = [
  { domain: "@slack.invalid", name: "Slack", logo: slackLogo },
  { domain: "@teams.invalid", name: "Microsoft Teams", logo: teamsLogo },
  { domain: "@whatsapp.invalid", name: "WhatsApp", logo: whatsappLogo },
];
/** The app that a member uses Setall in, as far as their account says. */
const cameFrom = ({ user }: Member) => APPS.find(({ domain }) => user.email.toLowerCase().endsWith(domain)) ?? null;

/** One request invites one address, and the server takes a limited number a day. */
const MAX_EMAILS = 20;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
function readEmails(text: string) {
  const parts = [...new Set(text.toLowerCase().split(/[\s,;，；]+/).filter(Boolean))];
  return { emails: parts.filter((part) => EMAIL.test(part)), wrong: parts.filter((part) => !EMAIL.test(part)) };
}

const inviteEmail = (email: string, { role = "member", resend }: { role?: string; resend?: boolean } = {}) =>
  api("/api/auth/organization/invite-member", { method: "POST", body: { email, role, organizationId: me()?.orgId, ...(resend && { resend }) } }).catch(() => null);
/** Whether the team has had all its invitations of the day. */
const overLimit = async (response: Awaited<ReturnType<typeof inviteEmail>>) => (await response?.json().catch(() => null) as { code?: string } | null | undefined)?.code === "invite_daily_limit";

async function readInvites(): Promise<EmailInvite[] | null> {
  if (!isAdmin()) return [];
  const list = await get<EmailInvite[]>(`/api/auth/organization/list-invitations?organizationId=${me()?.orgId ?? ""}`).catch(() => null);
  return list?.filter(({ status }) => status === "pending") ?? null;
}

const matches = (query: string, ...words: string[]) => words.join(" ").toLowerCase().includes(query.trim().toLowerCase());

/** Everyone on the team: who they are, what they may do, the app they use Setall in, and since when. */
function MemberTable(props: { members: Member[] }) {
  /** A narrow page keeps the names and the roles. */
  const whole = () => pageWidth() >= 620;
  return (
    <Card>
      <Table accessibilityLabel={t("people.members")}>
        <TableBody>
          <Each of={props.members} key={(member) => member.id}>
            {(member, index) => (
              <TableRow testID="member" class={`${dense() ? ROW : "min-h-[70px]"} border-b-0 px-3 hover:bg-transparent ${divided(index())}`}>
                {/* The library's cell is one line of text, and these hold more. */}
                <OwnCell class="min-w-0 flex-1 flex-row items-center gap-3.5 px-2">
                  <Face round name={member().user.name} image={member().user.image} size={32} />
                  <View class="min-w-0 shrink flex-1">
                    <Text class={`truncate text-foreground ${named()}`}>{member().user.name}</Text>
                    <Text class={`truncate text-muted-foreground ${small()}`}>{cameFrom(member())?.name ?? member().user.email}</Text>
                  </View>
                </OwnCell>
                <TableCell class="w-24 flex-none">{t(member().role === "admin" ? "people.admin" : "people.member")}</TableCell>
                <If when={whole()}>
                  <OwnCell class="w-14 flex-none justify-center px-2">
                    <If when={cameFrom(member())}>{(app) => <Image src={app().logo} accessibilityLabel={t("people.uses", { app: app().name })} style={{ width: 18, height: 18 }} />}</If>
                  </OwnCell>
                  <TableCell class="w-36 flex-none items-end" labelClass={`text-muted-foreground ${small()}`}>{dateText(member().createdAt)}</TableCell>
                </If>
              </TableRow>
            )}
          </Each>
        </TableBody>
      </Table>
    </Card>
  );
}

type RowAction = { label: string; run: () => void };

/** Someone who is invited. `also` is what can be done beside the `action`, and `trouble` what went wrong with either. */
function InviteRow(props: { name: string; image?: string | null; about: string; first: boolean; busy: boolean; action?: RowAction | null; also?: RowAction | null; done?: string | null; trouble?: string | null }) {
  return (
    <View testID="invite-row" class={`${dense() ? ROW : "min-h-[70px]"} flex-row items-center gap-3.5 px-5 py-3 ${divided(props.first ? 0 : 1)}`}>
      <Face round name={props.name} image={props.image} size={32} />
      <View class="min-w-0 shrink flex-1">
        <Text class={`truncate text-foreground ${named()}`}>{props.name}</Text>
        <Text class={`text-muted-foreground ${small()}`}>{props.about}</Text>
        <Trouble text={props.trouble} />
      </View>
      <If when={props.also}>{(also) => <Button variant="ghost" size="sm" accessibilityLabel={`${also().label} ${props.name}`} disabled={props.busy} onPress={() => also().run()}>{also().label}</Button>}</If>
      <If when={props.action} else={<If when={props.done}><Text class={`text-muted-foreground ${small()}`}>{props.done}</Text></If>}>
        {(action) => <Chip label={action().label} about={props.name} disabled={props.busy} onPress={() => action().run()} />}
      </If>
    </View>
  );
}

/** Who is on the team and who is invited, where there is room for a table. `inviting` begins with the invitations open. */
export function MembersPage(props: { back?: Back | null; people: People; inviting?: boolean }) {
  const { people } = props;
  const tab = signal<"members" | "invites">("members");
  const query = signal("");
  const inviting = signal(Boolean(props.inviting) && isAdmin());
  const emails = signal<EmailInvite[] | null>(null);
  const emailsFailed = signal(false);
  const busy = signal(false);
  /** What went wrong, and with whose invitation. */
  const failed = signal<{ id: string | null; text: string } | null>(null);
  const troubleOf = (id: string | null) => failed()?.id === id ? failed()!.text : null;
  /** Those whom Setall has reminded from this page. */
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
      if (result.failed) failed.set({ id: some.length === 1 ? some[0]!.id : null, text: t("people.failed", { people: peopleText(result.failed) }) });
      // Whoever it did not reach can still be reminded, which the list that was just read says.
      const open = late().map(({ id }) => id);
      reminded.update((all) => [...all, ...ids.filter((id) => !open.includes(id))]);
    });
    Haptics.notification(result.failed ? "error" : "success");
  }

  const cancel = (id: string) => api("/api/auth/organization/cancel-invitation", { method: "POST", body: { invitationId: id } }).catch(() => null);
  async function revoke({ id, email }: EmailInvite) {
    if (!await confirm({ title: t("people.revoke_title", { email }), about: t("people.revoke_body"), yes: t("people.revoke") })) return;
    batch(() => { busy.set(true); failed.set(null); });
    const response = await cancel(id);
    batch(() => { busy.set(false); if (!response?.ok) failed.set({ id, text: t("people.revoke_failed") }); });
    await loadEmails();
  }
  /** Sends an invitation that ran out again. The server makes a new one, which takes the place of the old. */
  async function again({ id, email, role }: EmailInvite) {
    batch(() => { busy.set(true); failed.set(null); });
    const response = await inviteEmail(email, { role: role ?? "member", resend: true });
    const next = response?.ok ? await response.json().catch(() => null) as { id?: string } | null : null;
    if (next?.id && next.id !== id) await cancel(id);
    if (response?.ok) await loadEmails();
    const limit = !response?.ok && await overLimit(response);
    batch(() => { busy.set(false); if (!response?.ok) failed.set({ id, text: limit ? t("people.daily_limit", { emails: email }) : t("people.again_failed") }); });
    Haptics.notification(response?.ok ? "success" : "error");
  }

  const expired = ({ expiresAt }: EmailInvite) => new Date(expiresAt).getTime() <= Date.now();
  const search = (look: string) => <SearchField testID="people-search" label={t("people.search")} value={query()} onChange={query.set} class={look} />;
  return (
    <Page
      testID="team" back={props.back} title={t("people.members")}
      actions={<If when={isAdmin()} else={search("w-60 shrink")}><Button onPress={() => inviting.set(true)}>{t("people.invite_people")}</Button></If>}
      bar={
        isAdmin() ? (
          <Filters search={search("w-full")}>
            <Views
              label={t("tools.show")}
              options={[{ value: "members", label: t("people.members"), count: people.members()?.length }, { value: "invites", label: t("people.invites"), count: people.members() ? count() : undefined }]}
              value={tab()}
              onChange={(next) => tab.set(next)}
            />
          </Filters>
        ) : undefined
      }
    >
      <Trouble class="pb-3" text={troubleOf(null)} />
      <If when={people.members()} else={<If when={people.failed()} else={<WaitingRows round rows={6} />}><Nothing text={t("common.load_failed")} onRetry={load} /></If>}>
        <If when={tab() === "members"} else={
          <View class="gap-3">
            <If when={late().length > 1 && !query().trim()}>
              <View class="flex-row items-center justify-between gap-3">
                <Text class={`shrink text-muted-foreground ${small()}`}>{t("people.late", { people: peopleText(late().length) })}</Text>
                <Chip label={t("people.remind_all")} disabled={busy()} onPress={() => void remind(late())} />
              </View>
            </If>
            <If when={inSlack().length + byEmail().length} else={<If when={!emailsFailed()}><Nothing text={t(query().trim() ? "people.no_match" : "people.no_invites")} /></If>}>
              <Card>
                <Each of={inSlack()} key={(person) => person.id}>
                  {(person, index) => (
                    <InviteRow
                      first={!index()} name={person().name} image={person().image} about={t("people.asked_slack")} busy={busy()} trouble={troubleOf(person().id)}
                      action={person().remindable ? { label: t("people.remind"), run: () => void remind([person()]) } : null}
                      done={reminded().includes(person().id) ? t("people.reminded") : null}
                    />
                  )}
                </Each>
                <Each of={byEmail()} key={(invite) => invite.id}>
                  {(invite, index) => {
                    const end = { label: t("people.revoke"), run: () => void revoke(invite()) };
                    return (
                      <InviteRow
                        first={!index() && !inSlack().length} name={invite().email} busy={busy()} trouble={troubleOf(invite().id)}
                        about={expired(invite()) ? t("people.expired") : t("people.expires", { date: dateText(invite().expiresAt) })}
                        action={expired(invite()) ? { label: t("people.again"), run: () => void again(invite()) } : end}
                        also={expired(invite()) ? end : null}
                      />
                    );
                  }}
                </Each>
              </Card>
            </If>
            <If when={emailsFailed()}><Nothing text={t("people.emails_failed")} onRetry={() => void loadEmails()} /></If>
          </View>
        }>
          <If when={members().length} else={<Nothing text={t("people.no_match")} />}>
            <MemberTable members={members()} />
          </If>
        </If>
      </If>
      <InviteDialog open={inviting()} people={people} onClose={() => inviting.set(false)} onSent={() => { tab.set("invites"); void loadEmails(); }} />
    </Page>
  );
}

type Way = "slack" | "email" | "link";

/** Invites from Slack, by email or with a link. Everyone in Slack is chosen at first, and the admin can leave people out. */
function InviteDialog(props: { open: boolean; people: People; onClose: () => void; onSent: () => void }) {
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
  /** The link did not load, which is no matter for the other ways. */
  const lost = signal(false);
  /** What the admin is asked about the link, which stops working with either. */
  const ending = signal<"reset" | "off" | null>(null);
  onOpening(() => props.open, () => {
    // Addresses that were not sent yet are still there, for whoever only left to look one up.
    batch(() => { picked.set(text().trim() ? "email" : null); chosen.set(null); trouble.set(null); token.set(undefined); ending.set(null); });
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

  /** Whoever is invited now is in the list behind the dialog. */
  function done() {
    props.onClose();
    props.onSent();
  }

  async function sendSlack() {
    const sent = await run(async () => {
      const result = await people.write(selected().map(({ id }) => id));
      return result.failed ? t("people.failed", { people: peopleText(result.failed) }) : null;
    });
    if (sent) done();
  }

  async function sendEmails() {
    const { emails, wrong } = readEmails(text());
    if (wrong.length) return trouble.set(t("people.wrong_emails", { emails: wrong.join(t("common.list")) }));
    if (!emails.length) return trouble.set(t("people.email_required"));
    if (emails.length > MAX_EMAILS) return trouble.set(t("people.too_many", { max: MAX_EMAILS }));
    const left: string[] = [];
    let limit = false;
    const sent = await run(async () => {
      for (const email of emails) {
        const response = limit ? null : await inviteEmail(email);
        if (response?.ok) continue;
        left.push(email);
        limit ||= await overLimit(response);
      }
      return left.length ? t(limit ? "people.daily_limit" : "people.not_invited", { emails: left.join(t("common.list")) }) : null;
    });
    // Whoever got no invitation is still in the field, for another try.
    text.set(left.join("\n"));
    if (sent) done();
    else if (left.length < emails.length) props.onSent();
  }

  const link = createCopy(() => serverUrl(`/join/${token() ?? ""}`));
  async function loadLink() {
    if (!isAdmin()) return;
    lost.set(false);
    const current = await teamPath("invite-link").then((path) => get<InviteLink>(path)).catch(() => undefined);
    if (current) token.set(current.token);
    else lost.set(true);
  }
  const setLink = (method: "POST" | "DELETE") => run(async () => {
    const response = await api(await teamPath("invite-link"), { method });
    if (!response.ok) return t("people.link_failed");
    link.copied.set(false);
    const next = (await response.json() as InviteLink).token;
    batch(() => { token.set(next); ending.set(null); });
    return null;
  });

  const foot = () => {
    if (way() === "link") return <Cta look="quiet" label={t("common.done")} onPress={props.onClose} />;
    return (
      <>
        <Cta look="quiet" label={t("common.cancel")} onPress={props.onClose} />
        <If when={way() === "slack"} else={<Cta label={t("people.send_emails")} busy={busy()} disabled={!text().trim()} onPress={() => void sendEmails()} />}>
          <Cta
            label={everyone() && selected().length > 1 ? t("people.send_all", { count: selected().length }) : selected().length ? t("people.send", { people: peopleText(selected().length) }) : t("people.choose")}
            busy={busy()}
            disabled={!selected().length}
            onPress={() => void sendSlack()}
          />
        </If>
      </>
    );
  };
  return (
    <FormPanel open={props.open} testID="invite-dialog" size={480} title={t("people.invite_people")} onClose={props.onClose} foot={foot()}>
      <Views<Way>
        label={t("people.how")}
        options={[...(people.slack() ? [{ value: "slack" as const, label: t("people.from_slack") }] : []), { value: "email", label: t("signin.email") }, { value: "link", label: t("people.link") }]}
        value={way()}
        onChange={(next) => batch(() => { picked.set(next); trouble.set(null); ending.set(null); })}
      />
      <If when={way() === "slack"}>
        <If when={fresh().length} else={<Nothing text={t("people.nobody")} />}>
          <View class="flex-row items-center justify-between gap-3">
            <Text class={`text-foreground ${named()}`}>{everyone() ? t("people.everyone", { people: peopleText(fresh().length) }) : peopleText(selected().length)}</Text>
            <TextButton label={t(selected().length ? "people.clear" : "people.select_all")} onPress={() => chosen.set(selected().length ? [] : null)} />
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
                      class={`w-full flex-row-reverse items-center gap-3 px-4 hover:bg-row-hover ${dense() ? "min-h-[52px]" : "min-h-[60px]"} ${divided(index())}`}
                      labelClass="min-w-0 flex-1"
                    >
                      <View class="flex-row items-center gap-3.5">
                        <Face round name={person().name} image={person().image} size={dense() ? 28 : 32} />
                        <Text class={`shrink truncate text-foreground ${named()}`}>{person().name}</Text>
                      </View>
                    </Checkbox>
                  );
                }}
              </Each>
            </Scroll>
          </View>
          <Text class={`text-muted-foreground ${small()}`}>{t("people.on_behalf")}</Text>
        </If>
      </If>
      <If when={way() === "email"}>
        <Field disabled={busy()}>
          <FieldLabel>{t("people.emails")}</FieldLabel>
          <Textarea autoFocus={dense()} accessibilityLabel={t("people.emails")} placeholder="name@company.com, another@company.com" autoCapitalize="none" autoCorrect={false} value={text()} onChange={({ value }) => text.set(value)} class="max-h-40 min-h-24" />
          <FieldDescription>{t("people.emails_about")}</FieldDescription>
        </Field>
      </If>
      <If when={way() === "link"}>
        <Text class={`text-pretty text-muted-foreground ${small()}`}>{t("people.link_about")}</Text>
        <If when={lost()}><Nothing text={t("common.load_failed")} onRetry={() => void loadLink()} /></If>
        <If when={token()} else={<If when={token() === null}><View class="items-start"><Button loading={busy()} onPress={() => void setLink("POST")}>{t("people.link_create")}</Button></View></If>}>
          <View class="gap-3">
            <InputGroup>
              <Input readonly accessibilityLabel={t("people.link")} value={serverUrl(`/join/${token() ?? ""}`)} />
              <InputGroupAddon align="inlineEnd"><InputGroupButton icon={link.copied() ? "check" : "copy"} onPress={link.copy}>{t(link.copied() ? "common.copied" : "common.copy_link")}</InputGroupButton></InputGroupAddon>
            </InputGroup>
            <If when={ending()} else={
              <View class="flex-row gap-2">
                <Button variant="outline" size="sm" onPress={() => ending.set("reset")}>{t("people.link_reset")}</Button>
                <Button variant="ghost" size="sm" onPress={() => ending.set("off")}>{t("people.link_off")}</Button>
              </View>
            }>
              {(how) => (
                <View testID="link-ending" class="gap-3 rounded-lg bg-muted px-4 py-3">
                  <View class="gap-0.5">
                    <Text class={`text-foreground ${named()}`}>{t(`people.link_${how()}_title`)}</Text>
                    <Text class={`text-pretty text-muted-foreground ${small()}`}>{t(`people.link_${how()}_body`)}</Text>
                  </View>
                  <View class="flex-row justify-end gap-2">
                    <Button variant="outline" size="sm" disabled={busy()} onPress={() => batch(() => { ending.set(null); trouble.set(null); })}>{t("common.cancel")}</Button>
                    <Button variant="destructive" size="sm" loading={busy()} onPress={() => void setLink(how() === "off" ? "DELETE" : "POST")}>{t(how() === "off" ? "people.link_off" : "people.link_reset")}</Button>
                  </View>
                </View>
              )}
            </If>
          </View>
        </If>
      </If>
      <Trouble text={trouble()} />
    </FormPanel>
  );
}
