import { cleanup, effect, keymap, platform, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { Kbd } from "nsh-ui";

import { CHAT_UPLOAD_MAX_BYTES } from "../../../packages/protocol/src/chat-upload-limits";
import { Round } from "./chat-parts";
import { createNextStep, type NextStepController } from "./next-step";
import type { Room } from "./room";
import { dense, IconButton } from "./ui";
import { AttachButton, Tray } from "./uploads";
import { VoiceBar } from "./voice";

/** The look of the words between the buttons. */
const words = () => dense() ? "min-h-9 py-2 text-[15px] leading-5" : "min-h-[46px] py-3 text-base";

/**
 * Where the person writes. The field is nsh's own: the library's `Textarea` cannot finish a word that an input method still
 * composes, and a press on Send would leave that word behind.
 */
export function Composer(props: { room: Room; next?: NextStepController }) {
  const { chat, draft, uploads, voice, ready, send } = props.room;
  /** What the person writes now says what should change about the request. Some take only their buttons. */
  const revising = () => {
    const open = chat.sending() ? null : chat.open();
    return open?.prompt.kind === "approval" && !open.apart;
  };
  const step = props.next ?? createNextStep(props.room);
  const empty = () => !draft().trim() && !uploads.items().length;
  /** What the round button does now: with nothing to send, it stops the reply. */
  const stops = () => chat.sending() !== null && !chat.greeting() && empty();
  // Only from the empty field: anywhere else the key closes a menu or a panel, and with words in the field it must not cost the person the reply.
  effect(() => {
    if (platform.desktop && stops() && !chat.stopping() && !draft() && step.typing() && !step.composing()) cleanup(keymap.bind("escape", props.room.stop, { when: "always" }));
  });
  return (
    <View testID="box" class={`border bg-card ${dense() ? "rounded-2xl border-input" : "rounded-[29px] border-border shadow-lg shadow-black/5"}`}>
      <Tray uploads={uploads} />
      <View class={`flex-row items-end ${dense() ? "p-2" : "min-h-14 p-[5px]"}`}>
        <If when={!voice.phase()} else={<VoiceBar voice={voice} />}>
          <AttachButton uploads={uploads} onPick={(kind) => void props.room.attach(kind)} />
          <View class={`flex-1 ${dense() ? "pl-2" : ""}`}>
            <Input
              ref={props.room.bind}
              testID="composer"
              accessibilityLabel={t("chat.placeholder")}
              accessibilityHint={step.text() ? t("chat.suggested", { text: step.text()! }) : undefined}
              placeholder={step.text() ? "" : t(revising() ? "decision.revise_placeholder" : "chat.placeholder")}
              multiline
              autoFocus={platform.desktop}
              submitBehavior={platform.desktop ? "submit" : "newline"}
              onSubmit={() => send()}
              onFocus={() => step.typing.set(true)}
              onBlur={() => step.typing.set(false)}
              value={draft()}
              onChange={({ value }) => draft.set(value)}
              onCompositionChange={({ composing }) => step.composing.set(composing)}
              pasteBehavior="report"
              pasteMaxSize={CHAT_UPLOAD_MAX_BYTES}
              onPaste={props.room.paste}
              class={`${words()} text-foreground caret-link placeholder:text-muted-foreground ${step.text() ? "absolute inset-0" : dense() ? "max-h-52" : "max-h-36"}`}
            />
            {/* It gives the field its height, so a computer shows all of it, and lets a press through to the field. */}
            <If when={step.text()}>
              {(text) => (
                <View testID="next-step" class="pointer-events-none flex-row items-end">
                  <Text accessibilityElementsHidden class={`shrink ${words()} text-muted-foreground ${dense() ? "" : "flex-1 truncate"}`}>{text()}</Text>
                  <If when={platform.desktop} else={<IconButton icon="arrowUpLeft" label={t("chat.use_suggestion")} onPress={() => step.accept("touch")} tint="tint-muted-foreground" size={18} class="pointer-events-auto -ml-2 h-[46px]" />}>
                    <View accessibilityElementsHidden class={`mb-2 ml-2 ${step.typing() ? "" : "opacity-0"}`}><Kbd>Tab</Kbd></View>
                  </If>
                </View>
              )}
            </If>
          </View>
          <View class={dense() ? "mr-1" : ""}><Round icon="mic" label={t("voice.start")} onPress={voice.start} /></View>
          <If
            when={stops()}
            else={<Round icon="arrowUp" label={t("chat.send")} disabled={!ready()} look={ready() ? "solid" : "quiet"} onPress={() => send()} />}
          >
            <Round icon="stop" label={t(chat.stopping() ? "chat.stopping" : "chat.stop")} keys="escape" busy={chat.stopping()} look="dark" onPress={props.room.stop} />
          </If>
        </If>
      </View>
    </View>
  );
}
