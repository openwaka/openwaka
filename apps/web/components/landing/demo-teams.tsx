import {
  Bell,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Folder,
  MessageSquare,
  Paperclip,
  Plus,
  SendHorizontal,
  Sparkles,
  ThumbsUp,
  Users,
} from "lucide-react";
import { approvalWaitingStatus, localizeApprovalOutcome } from "@waka/protocol/approval-copy";
import type { DemoMessage, DemoReaction, DemoScene, LandingCopy } from "@/components/landing/copy";
import { FileIcon, SceneChips, SceneStack, type SkinProps } from "@/components/landing/demo-parts";
import { SampleAvatar } from "@/components/landing/sample-avatar";
import { WakaMark } from "@/components/waka-mark";
import type { Locale } from "@/lib/locale";

type Copy = LandingCopy["demo"]["teams"];

const RAIL_ICONS = [
  { key: "activity", Icon: Bell, active: false },
  { key: "chat", Icon: MessageSquare, active: false },
  { key: "teams", Icon: Users, active: true },
  { key: "calendar", Icon: Calendar, active: false },
  { key: "files", Icon: Folder, active: false },
] as const;

/**
 * The demo as New Microsoft Teams (Fluent 2 light theme): the narrow left app rail with Teams active, the team's
 * channel list, and a channel feed where each thread lives inside an elevated white post card with replies stacked
 * underneath. External actions use a Fluent Adaptive Card with an indigo accent bar and primary Approve button.
 */
export function TeamsSkin({ copy, scene, live, shown, pick, locale }: SkinProps<Copy> & { locale: Locale }) {
  const current = copy.scenes[scene];
  return (
    <div className="grid h-full min-w-0 bg-[#F5F5F5] text-[#242424] md:grid-cols-[48px_204px_minmax(0,1fr)]">
      {/* Far-left Microsoft Teams app rail */}
      <div aria-hidden className="hidden flex-col items-center gap-1 border-r border-[#E0E0E0] bg-[#EBEBEB] py-3 md:flex">
        {RAIL_ICONS.map(({ key, Icon, active }) => (
          <span
            key={key}
            className={`relative flex size-10 items-center justify-center rounded-[6px] ${active ? "bg-white text-[#5B5FC7] shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-[#616161]"}`}
          >
            {active ? <span className="absolute left-0 h-5 w-[3px] rounded-r-full bg-[#5B5FC7]" /> : null}
            <Icon className="size-[18px]" strokeWidth={active ? 2.1 : 1.7} />
          </span>
        ))}
      </div>

      {/* Team & channel list sidebar */}
      <div className="hidden flex-col gap-3 border-r border-[#E0E0E0] bg-[#F5F5F5] py-3.5 md:flex">
        <span className="flex items-center gap-2.5 px-3.5 text-[15px] font-bold text-[#242424]">
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-[6px] bg-gradient-to-br from-[#6264A7] to-[#464775] text-xs font-bold text-white shadow-[0_1px_2px_rgba(70,71,117,0.3)]">
            {copy.team.slice(0, 2)}
          </span>
          <span className="truncate">{copy.team}</span>
          <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-[#616161]" />
        </span>
        <div className="flex flex-col gap-0.5 px-2">
          <span className="flex items-center gap-1 px-2 pb-1 text-[12px] font-semibold tracking-[0.01em] text-[#616161]">
            <ChevronDown aria-hidden className="size-3.5" />
            {copy.channels}
          </span>
          {copy.scenes.map((s, index) => {
            const active = index === scene;
            return (
              <button
                key={s.chat}
                type="button"
                aria-pressed={active}
                onClick={() => pick(index)}
                className={`relative flex h-8 items-center gap-2 rounded-[6px] px-3 text-left text-[14px] transition-colors ${active ? "bg-white font-semibold text-[#242424] shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-[#424242] hover:bg-[#EAEAEA]"}`}
              >
                {active ? <span aria-hidden className="absolute left-0 h-4 w-[3px] rounded-r-full bg-[#5B5FC7]" /> : null}
                <span className="truncate">{s.chat}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main channel feed */}
      <div className="flex min-w-0 flex-col bg-[#F5F5F5]">
        <div className="flex h-[52px] items-center gap-2.5 border-b border-[#E0E0E0] bg-white px-4 sm:px-5">
          <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-[5px] bg-[#5B5FC7] text-[11px] font-bold text-white">
            {copy.team.slice(0, 1).toUpperCase()}
          </span>
          <span className="truncate text-[16px] font-bold text-[#242424]">{current.chat}</span>
          <span aria-hidden className="ml-auto hidden shrink-0 items-center gap-1.5 sm:flex">
            <span className="flex -space-x-1.5">
              <SampleAvatar name="Mia" className="size-6 rounded-full text-[10px] ring-2 ring-white" />
              <SampleAvatar name="Leo" className="size-6 rounded-full text-[10px] ring-2 ring-white" />
              <span className="flex size-6 overflow-hidden rounded-full bg-[#1029D6] ring-2 ring-white">
                <WakaMark className="size-6" />
              </span>
            </span>
            <span className="text-xs font-medium text-[#616161]">3</span>
          </span>
        </div>

        <SceneChips scenes={copy.scenes} scene={scene} pick={pick} active="border-[#5B5FC7] bg-[#5B5FC7] text-white" />

        <div className="flex-1 px-3 py-4 sm:px-5 sm:py-5">
          <SceneStack
            scenes={copy.scenes}
            scene={scene}
            live={live}
            shown={shown}
            className="self-start overflow-hidden rounded-[8px] border border-[#E0E0E0] bg-white shadow-[0_2px_8px_rgba(0,0,0,0.06)]"
            item={(_, index) => (index === 0 ? "px-4 py-4 sm:px-5" : "border-t border-[#EFEFEF] bg-[#FAFAFA] px-4 py-3.5 sm:px-5")}
            render={(message, index, s, answered) => (
              <TeamsMessage
                message={message}
                replies={index === 0 ? s.messages.filter((m) => m.kind !== "divider").length - 1 : 0}
                repliesText={copy.replies}
                approval={{ locale, answered, approver: lastPerson(s.messages.slice(0, index)) }}
              />
            )}
          />
        </div>

        <div className="mx-3 mb-3 flex items-center gap-2.5 rounded-[6px] border border-[#D1D1D1] border-b-2 border-b-[#5B5FC7] bg-white px-3.5 py-2.5 text-[14px] text-[#707070] shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:mx-5 sm:mb-4">
          <Plus aria-hidden className="size-4 shrink-0 text-[#616161]" />
          <span className="min-w-0 flex-1 truncate">{copy.composer.replace("{chat}", current.chat)}</span>
          <Paperclip aria-hidden className="hidden size-4 shrink-0 text-[#616161] sm:block" />
          <SendHorizontal aria-hidden className="size-4 shrink-0 text-[#5B5FC7]" />
        </div>
      </div>
    </div>
  );
}

function TeamsMessage({
  message,
  replies = 0,
  repliesText,
  approval,
}: {
  message: DemoMessage;
  replies?: number;
  repliesText?: string;
  approval?: { locale: Locale; answered: boolean; approver?: string };
}) {
  if (message.kind === "divider") return null;
  const waka = message.kind === "waka";
  return (
    <div className="flex w-full min-w-0 items-start gap-3">
      {waka ? (
        <span className="flex size-8 shrink-0 overflow-hidden rounded-full bg-[#1029D6]">
          <WakaMark aria-hidden className="size-8" />
        </span>
      ) : (
        <SampleAvatar name={message.who} className="size-8 rounded-full text-xs" />
      )}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <b className="text-[14px] font-semibold text-[#242424]">{waka ? "Setall" : message.who}</b>
          {waka ? <span className="rounded-[4px] bg-[#EBEFFC] px-1.5 py-[1px] text-[10px] font-semibold text-[#4F52B2]">APP</span> : null}
          <span className="text-xs text-[#616161]">{message.time}</span>
        </span>
        {waka && message.buttons && approval ? (
          <TeamsApprovalCard prompt={message.text} buttons={message.buttons} {...approval} />
        ) : (
          <p className="m-0 text-[14.5px] leading-[1.5] text-[#242424]">
            {message.kind === "person" && message.mention ? (
              <span className="rounded-[4px] bg-[#EBEFFC] px-1 py-0.5 font-semibold text-[#4F52B2]">@Setall</span>
            ) : null}
            {message.kind === "person" && message.mention ? " " : null}
            {message.text}
          </p>
        )}
        {waka && message.file ? (
          <span className="mt-1 flex w-[300px] max-w-full items-center gap-3 rounded-[6px] border border-[#E0E0E0] bg-white px-3 py-2 shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
            <FileIcon type={message.file.type} />
            <span className="flex min-w-0 flex-col">
              <b className="truncate text-[13.5px] font-semibold text-[#242424]">{message.file.name}</b>
              <span className="text-xs text-[#616161]">{message.file.size}</span>
            </span>
          </span>
        ) : null}
        {message.reactions ? <TeamsReactions reactions={message.reactions} /> : null}
        {replies > 0 && repliesText ? (
          <span className="mt-1 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#5B5FC7]">
            <MessageSquare aria-hidden className="size-3.5" />
            {repliesText.replace("{n}", String(replies))}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Crisp Fluent reaction pills using SVG icons so headless and cross-OS rendering never falls back to tofu boxes. */
function TeamsReactions({ reactions }: { reactions: readonly DemoReaction[] }) {
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {reactions.map((reaction) => (
        <span
          key={reaction.emoji}
          className="inline-flex h-6 items-center gap-1 rounded-full border border-[#D6D8F2] bg-white px-2 text-xs font-semibold text-[#4F52B2] shadow-[0_1px_1px_rgba(0,0,0,0.04)]"
        >
          {reaction.emoji === "👍" ? (
            <ThumbsUp aria-hidden className="size-3 text-[#5B5FC7]" />
          ) : reaction.emoji === "✅" ? (
            <CheckCircle2 aria-hidden className="size-3 text-[#107C10]" />
          ) : (
            <Sparkles aria-hidden className="size-3 text-[#B26B00]" />
          )}
          {reaction.count}
        </span>
      ))}
    </span>
  );
}

/**
 * Teams Adaptive Card approval: Fluent left accent bar, request prompt, waiting line, and primary indigo Approve beside
 * neutral Deny. Once answered, switches to a crisp green check icon + confirmed outcome without shifting layout height.
 */
function TeamsApprovalCard({
  prompt,
  buttons,
  answered,
  approver,
  locale,
}: {
  locale: Locale;
  prompt: string;
  buttons: readonly string[];
  answered: boolean;
  approver?: string;
}) {
  const [approve, deny] = buttons;
  return (
    <div className="mt-1 flex w-[440px] max-w-full flex-col gap-2 rounded-[8px] border border-[#E0E0E0] border-l-[3px] border-l-[#5B5FC7] bg-white px-4 py-3 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
      <b className="text-[14px] leading-[1.45] font-semibold text-[#242424]">{prompt}</b>
      <div className="grid items-center">
        <div aria-hidden={!answered} className={`col-start-1 row-start-1 flex items-center gap-2 ${answered ? "" : "invisible"}`}>
          <CheckCircle2 aria-hidden className="size-4 shrink-0 text-[#107C10]" />
          <b className="text-[14px] font-semibold text-[#107C10]">
            {localizeApprovalOutcome("accepted", locale, approver ? `@${approver}` : undefined)}
          </b>
        </div>
        <div aria-hidden={answered} className={`col-start-1 row-start-1 flex flex-col gap-2 ${answered ? "invisible" : ""}`}>
          <span className="text-[12.5px] text-[#616161]">{approvalWaitingStatus(locale, approver && `@${approver}`)}</span>
          <span className="flex flex-wrap gap-2">
            <span className="inline-flex h-8 items-center rounded-[4px] border border-[#5B5FC7] bg-[#5B5FC7] px-3 text-[13px] font-semibold text-white">{approve}</span>
            <span className="inline-flex h-8 items-center rounded-[4px] border border-[#D1D1D1] bg-white px-3 text-[13px] font-semibold text-[#242424]">{deny}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function lastPerson(messages: readonly DemoMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === "person") return message.who;
  }
  return undefined;
}
