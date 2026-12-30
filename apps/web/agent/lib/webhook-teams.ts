import { createHash } from "node:crypto";
import { db, EventHandlerConfigError } from "@waka/db";
import { teamsEnabled } from "../../lib/teams-config";
import { verifiedTeamsConversation } from "./teams-directory";
import { teamsChannelReaders } from "./teams-event-access";
import { isTeamsShared } from "./teams-history";
import { teamsPlaceLabel } from "./teams-reach";
import { listTeams } from "./teams-rooms";
import { readTeamsDestination, teamsDestination } from "./teams-scheduled";

type Actor = { organizationId: string; userId: string };
type Target = NonNullable<ReturnType<typeof teamsDestination>>;
type Option = { id: string; name: string; personal: boolean };
type Destination = { platform: "teams"; memberId: string; channelId: string; chatType: Target["chatType"]; label: string };

// Bind selection to the exact installation, member and room without exposing a routing address.
const choiceId = (target: Target) => createHash("sha256").update(target.channelId).digest("hex");

export async function webhookTeams(actor: Actor, caller: AbortSignal, selected?: string) {
  const { organizationId, userId } = actor;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(40_000)]);
  const options: Option[] = [];
  let partial = false;
  let destination: Destination | undefined;
  const [member, link] = await Promise.all([
    db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: { organizationId } }),
  ]);
  if (!member || !link || !await teamsEnabled(organizationId)) throw new EventHandlerConfigError("Teams unavailable.");
  const memberId = member.id;
  function add(target: Target, name: string) {
    const id = choiceId(target);
    options.push({ id, name, personal: target.chatType === "p2p" });
    if (selected === id) destination = { platform: "teams", channelId: target.channelId, chatType: target.chatType, memberId, label: name };
  }
  async function direct() {
    const chat = await db.query.chat.findFirst({
      where: { organizationId, platform: "teams", chatType: "p2p", threadRootId: memberId },
      columns: { channelId: true }, orderBy: { createdAt: "desc" },
    });
    const target = chat && readTeamsDestination(chat.channelId);
    if (!target || target.chatType !== "p2p" || (selected && choiceId(target) !== selected)) return;
    if ((await verifiedTeamsConversation(organizationId, userId, target.fields, signal))?.scope === "personal") add(target, "");
  }
  async function channels() {
    const { rows, teams } = await listTeams(organizationId, signal);
    if (new Set(rows.map(row => row.teamId)).size > teams.length) partial = true;
    const candidates = teams.flatMap(team => team.conversations
      .filter(channel => !channel.type || channel.type === "standard").map(channel => ({ team, channel })));
    for (let i = 0; i < candidates.length; i += 4) {
      if (signal.aborted) { partial = true; break; }
      await Promise.all(candidates.slice(i, i + 4).map(async ({ team, channel }) => {
        if (!team.groupId) { partial = true; return; }
        if (await isTeamsShared({ orgId: organizationId, connectionId: link!.id, room: channel.id })) return;
        const evidence = { channelData: { team: { aadGroupId: team.groupId }, channel: { id: channel.id } } };
        const readers = await teamsChannelReaders(link!, channel.id, evidence, signal);
        if (!readers) { partial = true; return; }
        const person = await readers.memberPerson(memberId);
        if (!person) return;
        const target = teamsDestination({
          teamsConnectionId: link!.id, teamsTenantId: link!.teamsTenantId, teamsUserId: person.id, teamsAadObjectId: person.aadObjectId,
          teamsConversationType: "channel", teamsConversationId: channel.id, teamsReplyToId: "",
        }, true);
        if (target) add(target, teamsPlaceLabel({ id: channel.id, scope: "channel", team: team.name, channel: channel.name }));
      }).map(task => task.catch(() => { partial = true; })));
      if (destination) break;
    }
  }
  await direct().catch(() => { partial = true; });
  if (!destination) await channels().catch(() => { partial = true; });
  caller.throwIfAborted();
  if (selected && !destination) throw new EventHandlerConfigError("Teams destination unavailable.");
  return { options: options.sort((a, b) => a.name.localeCompare(b.name)), partial, destination };
}
