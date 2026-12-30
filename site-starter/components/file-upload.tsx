"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { signInLanguage } from "@/app/sign-in/copy";
import site from "@/app/language.json";
import { type SiteFile, uploadFile } from "@/lib/files";
import { Button } from "@/components/ui/button";

const messages = {
  en: {
    choose: "Upload file", uploading: "Uploading", too_large: "Choose a file up to 20 MB.",
    unsupported: "Choose a non-empty file in a supported format.", quota: "Storage is full. Ask the team to delete some files.",
    network: "Upload failed. Check your connection and try again.", preview: "Uploads are available on the live site only.",
    save: "The file uploaded, but the record could not be saved.",
  },
  zh: {
    choose: "上传文件", uploading: "正在上传", too_large: "文件过大，请选择不超过 20 MB 的文件。",
    unsupported: "文件为空或格式不支持，请换一个文件。", quota: "存储空间已满，请联系团队删除一些文件。",
    network: "上传失败，请检查网络连接后重试。", preview: "只能在正式站点上传文件。",
    save: "文件已上传，但记录保存失败。",
  },
  de: {
    choose: "Datei hochladen", uploading: "Wird hochgeladen", too_large: "Wählen Sie eine Datei mit höchstens 20 MB.",
    unsupported: "Wählen Sie eine nicht leere Datei in einem unterstützten Format.", quota: "Der Speicher ist voll. Bitten Sie das Team, einige Dateien zu löschen.",
    network: "Upload fehlgeschlagen. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.", preview: "Uploads sind nur auf der veröffentlichten Website möglich.",
    save: "Die Datei wurde hochgeladen, aber der Eintrag konnte nicht gespeichert werden.",
  },
  pt: {
    choose: "Enviar arquivo", uploading: "Enviando", too_large: "Escolha um arquivo de até 20 MB.",
    unsupported: "Escolha um arquivo que não esteja vazio e tenha um formato compatível.", quota: "O armazenamento está cheio. Peça à equipe para excluir alguns arquivos.",
    network: "Falha no envio. Verifique a conexão e tente de novo.", preview: "Só é possível enviar arquivos no site publicado.",
    save: "O arquivo foi enviado, mas não foi possível salvar o registro.",
  },
};

export function FileUpload({ onUploaded }: { onUploaded: (file: SiteFile) => Promise<void> | void }) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const copy = messages[signInLanguage(site.language, null)];

  async function send(file: File) {
    setError("");
    setProgress(0);
    try {
      const saved = await uploadFile(file, setProgress);
      try { await onUploaded(saved); } catch { setError(copy.save); }
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(code === "too_large" || code === "quota" || code === "unsupported" || code === "preview" ? copy[code] : copy.network);
    } finally { setProgress(null); }
  }

  return <div className="space-y-2">
    <input hidden type="file" ref={input} onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) void send(file);
    }} />
    <Button type="button" disabled={progress !== null} onClick={() => input.current?.click()}>
      <Upload aria-hidden="true" />
      <span aria-live="polite">{progress === null ? copy.choose : `${copy.uploading} ${progress}%`}</span>
    </Button>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}
