export const AVATAR_SIZE = 128;
export const AVATAR_INPUT_MAX_BYTES = 10 * 1024 * 1024;
export const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
/** One request stays under Vercel's 4.5 MB request body limit. The browser shrinks a larger picture first. */
export const AVATAR_REQUEST_MAX_BYTES = 4 * 1024 * 1024;
