export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const PART_BYTES = 3 * 1024 * 1024;

export function unsupportedFile(name: string) {
  return /\.(exe|msi|com|bat|cmd|scr|ps1|vbs|apk)[.\s]*$/i.test(name);
}
