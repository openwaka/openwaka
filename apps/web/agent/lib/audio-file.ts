export function audioFile(file: { mediaType: string; filename?: string }) {
  const type = file.mediaType.split(";")[0]!.trim().toLowerCase();
  return type.startsWith("audio/") || ((type === "application/octet-stream" || type === "application/ogg") &&
    /\.(m4a|mp3|ogg|oga|opus|wav|flac|aac|caf)$/i.test(file.filename ?? ""));
}
