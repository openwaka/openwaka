import { isChannel } from "eve/channels";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import channel from "../channels/whatsapp";
import { requireMember } from "../lib/tool-support";
import { saveWhatsappAttachment } from "../lib/whatsapp-files";

export default defineTool({
  description: "Save a WhatsApp attachment from its Eve sandbox path to the sender's private inbox. Use it to keep a file, because a copy made with bash can be lost. For audio, also transcribe the voice note.",
  inputSchema: z.object({
    path: z.string().min(1).describe("The sandbox path from the attachment label."),
    mediaType: z.string().regex(/^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/i).describe("The media type from the attachment label."),
  }),
  async execute(input, ctx) {
    if (!isChannel(ctx.channel, channel)) throw new Error("This tool needs a WhatsApp attachment.");
    const auth = ctx.session.auth.current;
    // A scheduled turn can receive a file only when its creator joins from this same private chat.
    const joined = ctx.session.auth.steeredBy?.some(sender => sender.authenticator === "waka-whatsapp" &&
      sender.principalId === auth?.principalId && sender.attributes.memberId === auth.attributes.memberId &&
      sender.attributes.threadId === auth.attributes.threadId);
    if (auth?.authenticator !== "waka-whatsapp" || (auth.attributes.scheduledOccurrenceId && !joined) ||
        !ctx.channel.metadata.threadId || ctx.channel.metadata.threadId !== auth.attributes.threadId) {
      throw new Error("This attachment requires the original WhatsApp chat.");
    }
    const authorize = () => requireMember(ctx.session.auth);
    const identity = await authorize();
    const blobs = workspaceBlobStore(process.env, identity.orgId);
    const turnId = ctx.session.turn?.id;
    return saveWhatsappAttachment({
      ...input,
      identity,
      authorize,
      blobs,
      sandbox: await ctx.getSandbox(),
      signal: ctx.abortSignal,
      ...(ctx.session.id && turnId && ctx.callId && {
        billing: { auth: ctx.session.auth, sessionId: ctx.session.id, turnId, callId: ctx.callId },
      }),
    });
  },
});
