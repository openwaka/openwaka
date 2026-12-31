import { ChevronDown, MessagesSquare, Plus, SendHorizontal } from "lucide-react";
import { approvalWaitingStatus, localizeApprovalOutcome } from "@waka/protocol/approval-copy";
import type { DemoMessage, DemoReaction, DemoScene, LandingCopy } from "@/components/landing/copy";
import { FileIcon, SceneChips, SceneStack, type SkinProps } from "@/components/landing/demo-parts";
import { SampleAvatar } from "@/components/landing/sample-avatar";
import { WakaMark } from "@/components/waka-mark";
import type { Locale } from "@/lib/locale";

type Copy = LandingCopy["demo"]["teams"];

/**
 * The demo as Microsoft Teams in its light theme: the left team rail with channels, then the selected channel's
 * conversation. Setall answers an @mention in an internal channel, teammates follow up in the same channel, and
 * external actions wait for an Adaptive Card approval.
 */
export function TeamsSkin({ copy, scene, live, shown, pick, locale }: SkinProps<Copy> & { locale: Locale }) {
  const current = copy.scenes[scene];
  return (
    <div className="grid h-full min-w-0 bg-white text-[#242424] md:grid-cols-[220px_minmax(0,1fr)]">
      <div className="hidden flex-col gap-4 border-r border-[#E0E0E0] bg-[#F5F5F5] py-4 md:flex">
        <span className="flex items-center gap-2.5 px-4 text-[16px] font-bold text-[#242424]">
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-[6px] bg-[#5B5FC7] text-xs font-bold text-white">
            {copy.team.slice(0, 1).toUpperCase()}
          </span>
          <span className="truncate">{copy.team}</span>
          <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-[#616161]" />
        </span>
        <div className="flex flex-col gap-0.5 px-2">
          <span className="flex items-center gap-1 px-2 pb-1 text-[13px] font-medium text-[#616161]">
            <ChevronDown aria-hidden className="size-3.5" />
            {copy.channels}
          </span>
          {copy.scenes.map((s, index) => (
            <button
              key={s.chat}
              type="button"
              aria-pressed={index === scene}
              onClick={() => pick(index)}
              className={`flex h-8 items-center gap-2 rounded-[6px] px-3 text-left text-[14.5px] transition-colors ${index === scene ? "bg-[#EBEFFC] font-semibold text-[#4F52B2]" : "text-[#424242] hover:bg-[#EBEBEB]"}`}
            >
              <span className="truncate">{s.chat}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-col bg-[#FAFAFA]">
        <div className="flex h-[52px] items-center gap-2 border-b border-[#E0E0E0] bg-white px-5 text-[16px] font-bold text-[#242424]">
          <MessagesSquare aria-hidden className="size-4 shrink-0 text-[#5B5FC7]" />
          <span className="truncate">{current.chat}</span>
        </div>
        <SceneChips scenes={copy.scenes} scene={scene} pick={pick} active="border-[#5B5FC7] bg-[#5B5FC7] text-white" />
        <div className="flex-1">
          <SceneStack
            scenes={copy.scenes}
            scene={scene}
            live={live}
            shown={shown}
            className="gap-4 px-4 py-5 sm:px-5"
            item={(_, index) => (index > 0 ? "ml-[18px] border-l-2 border-[#D6D8F2] pl-3 sm:ml-[46px]" : "")}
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
        <div className="m-4 mt-0 flex items-center gap-2 rounded-[6px] border border-[#D1D1D1] border-b-2 border-b-[#5B5FC7] bg-white px-3 py-2.5 text-[14.5px] text-[#707070]">
          <Plus aria-hidden className="size-4 shrink-0 text-[#616161]" />
          <span className="min-w-0 flex-1 truncate">{copy.composer.replace("{chat}", current.chat)}</span>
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
    <div className="flex w-full min-w-0 items-start gap-2.5">
      {waka ? (
        <span className="flex size-9 shrink-0 overflow-hidden rounded-full bg-[#1029D6]">
          <WakaMark aria-hidden className="size-9" />
        </span>
      ) : (
        <SampleAvatar name={message.who} className="size-9 rounded-full text-xs" />
      )}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <b className="text-[14.5px] font-semibold text-[#242424]">{waka ? "Setall" : message.who}</b>
          {waka ? <span className="rounded-[3px] bg-[#EBEFFC] px-1 text-[10px] font-semibold text-[#4F52B2]">APP</span> : null}
          <span className="text-xs text-[#616161]">{message.time}</span>
        </span>
        {waka && message.buttons && approval ? (
          <TeamsApprovalCard prompt={message.text} buttons={message.buttons} {...approval} />
        ) : (
          <p className="m-0 text-[14.5px] leading-[1.5] text-[#242424]">
            {message.kind === "person" && message.mention ? <span className="font-semibold text-[#5B5FC7]">@Setall</span> : null}
            {message.kind === "person" && message.mention ? " " : null}
            {message.text}
          </p>
        )}
        {waka && message.file ? (
          <span className="mt-1 flex w-[300px] max-w-full items-center gap-3 rounded-[6px] border border-[#E0E0E0] bg-white px-3 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <FileIcon type={message.file.type} />
            <span className="flex min-w-0 flex-col">
              <b className="truncate text-sm font-semibold">{message.file.name}</b>
              <span className="text-xs text-[#616161]">{message.file.size}</span>
            </span>
          </span>
        ) : null}
        {message.reactions ? <TeamsReactions reactions={message.reactions} /> : null}
        {replies > 0 && repliesText ? (
          <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-[#5B5FC7]">
            {repliesText.replace("{n}", String(replies))}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function TeamsReactions({ reactions }: { reactions: readonly DemoReaction[] }) {
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {reactions.map((reaction) => (
        <span key={reaction.emoji} className="inline-flex h-6 items-center gap-1 rounded-full border border-[#D6D8F2] bg-[#F3F3FC] px-2 text-xs font-semibold text-[#4F52B2]">
          <span>{reaction.emoji}</span>
          {reaction.count}
        </span>
      ))}
    </span>
  );
}

/**
 * Teams Adaptive Card approval: Fluent top accent bar, request prompt, waiting line, and primary indigo Approve beside
 * neutral Deny. Once answered, switches to the confirmed outcome without shifting layout height.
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
    <div className="mt-0.5 flex w-[440px] max-w-full flex-col gap-2 rounded-[8px] border border-[#E0E0E0] border-t-[3px] border-t-[#5B5FC7] bg-white px-4 py-3 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
      <b className="text-[14.5px] leading-[1.47] font-semibold text-[#242424]">{prompt}</b>
      <div className="grid">
        <div aria-hidden={!answered} className={`col-start-1 row-start-1 flex flex-col gap-2 ${answered ? "" : "invisible"}`}>
          <span className="text-[14.5px]">
            <span aria-hidden>✅ </span>
            <b className="font-semibold">{localizeApprovalOutcome("accepted", locale, approver ? `@${approver}` : undefined)}</b>
          </span>
        </div>
        <div aria-hidden={answered} className={`col-start-1 row-start-1 flex flex-col gap-2 ${answered ? "invisible" : ""}`}>
          <span className="text-[13px] text-[#616161]">{approvalWaitingStatus(locale, approver && `@${approver}`)}</span>
          <span className="flex flex-wrap gap-2">
            <span className="inline-flex h-8 items-center rounded-[4px] border border-[#5B5FC7] bg-[#5B5FC7] px-3 text-[13.5px] font-semibold text-white">{approve}</span>
            <span className="inline-flex h-8 items-center rounded-[4px] border border-[#D1D1D1] bg-white px-3 text-[13.5px] font-semibold text-[#242424]">{deny}</span>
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
