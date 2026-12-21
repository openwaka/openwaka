import { defineDynamic, defineInstructions } from "eve/instructions";

export default defineDynamic(ctx => ctx.session.auth.current?.attributes.teamRequestRecipientId
  ? defineInstructions({ content: "This is a team request the current member accepted. The sender will receive the beginning of your final answer. Give a concise report of the requested outcome only. Never include credentials, unrelated personal information, private chat or private file links. Never delegate or schedule follow-ups. If blocked, explain what is missing." })
  : null);
