"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ArrowDownIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial="smooth"
    resize="smooth"
    role="log"
    {...props}
  />
);

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  ...props
}: ConversationContentProps) => {
  const { scrollRef, state } = useStickToBottomContext();

  // The library follows the content only. What grows below the conversation, such as a long draft, would cover its end.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Removing a file or warning grows the viewport. The browser can clamp scrollTop
    // before ResizeObserver fires. A clamp to the end is not a scroll up to read history.
    const keepFollowing = () => {
      if (state.isAtBottom && el.scrollHeight - el.clientHeight - el.scrollTop <= 1) {
        state.ignoreScrollToTop = el.scrollTop;
      }
    };
    el.addEventListener("scroll", keepFollowing, true);
    const observer = new ResizeObserver(() => {
      if (state.isAtBottom) state.scrollTop = state.calculatedTargetScrollTop;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", keepFollowing, true);
    };
  }, [scrollRef, state]);

  return (
    <StickToBottom.Content
      className={cn("flex flex-col gap-8 p-4", className)}
      {...props}
    />
  );
};

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({
  className,
  ...props
}: ConversationScrollButtonProps) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  const handleScrollToBottom = useCallback(() => {
    scrollToBottom();
  }, [scrollToBottom]);

  return (
    !isAtBottom && (
      <Button
        className={cn(
          "absolute bottom-4 left-[50%] translate-x-[-50%] rounded-full dark:bg-background dark:hover:bg-muted",
          className
        )}
        onClick={handleScrollToBottom}
        size="icon"
        type="button"
        variant="outline"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};
