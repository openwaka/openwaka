import type { CallRequestedData, Capability } from "eve/events";
import type { Locale } from "../../lib/locale";

export const progressLabels = {
  thinking: { en: "Thinking…", zh: "思考中…", "pt-BR": "Pensando…", de: "Denkt nach…" },
  web_search: { en: "Searching the web…", zh: "正在搜索网页…", "pt-BR": "Pesquisando na web…", de: "Durchsucht das Web…" },
  web_fetch: { en: "Reading a web page…", zh: "正在阅读网页…", "pt-BR": "Lendo uma página da web…", de: "Liest eine Webseite…" },
  bash: { en: "Running a command…", zh: "正在运行命令…", "pt-BR": "Executando um comando…", de: "Führt einen Befehl aus…" },
  send_file: { en: "Sending a file…", zh: "正在发送文件…", "pt-BR": "Enviando um arquivo…", de: "Sendet eine Datei…" },
  read_file: { en: "Reading a file…", zh: "正在读取文件…", "pt-BR": "Lendo um arquivo…", de: "Liest eine Datei…" },
  write_file: { en: "Writing a file…", zh: "正在写入文件…", "pt-BR": "Gravando um arquivo…", de: "Schreibt eine Datei…" },
  edit_file: { en: "Editing a file…", zh: "正在编辑文件…", "pt-BR": "Editando um arquivo…", de: "Bearbeitet eine Datei…" },
  skill: { en: "Loading a skill…", zh: "正在加载技能…", "pt-BR": "Carregando uma habilidade…", de: "Lädt einen Skill…" },
  connector: { en: "Using a connected service…", zh: "正在使用已连接的服务…", "pt-BR": "Usando um serviço conectado…", de: "Nutzt einen verbundenen Dienst…" },
  site: { en: "Building a site…", zh: "正在搭建网站…", "pt-BR": "Criando um site…", de: "Erstellt eine Website…" },
  image: { en: "Generating an image…", zh: "正在生成图片…", "pt-BR": "Gerando uma imagem…", de: "Erstellt ein Bild…" },
  video: { en: "Generating a video…", zh: "正在生成视频…", "pt-BR": "Gerando um vídeo…", de: "Erstellt ein Video…" },
  lookup: { en: "Looking up data…", zh: "正在查询数据…", "pt-BR": "Consultando dados…", de: "Fragt Daten ab…" },
  posthog: { en: "Checking PostHog…", zh: "正在查 PostHog…", "pt-BR": "Consultando o PostHog…", de: "Prüft PostHog…" },
  chart: { en: "Preparing a chart…", zh: "正在制作图表…", "pt-BR": "Preparando um gráfico…", de: "Erstellt ein Diagramm…" },
  agent: { en: "Working on a subtask…", zh: "正在处理子任务…", "pt-BR": "Executando uma subtarefa…", de: "Bearbeitet eine Teilaufgabe…" },
  working: { en: "Working…", zh: "处理中…", "pt-BR": "Trabalhando…", de: "Arbeitet…" },
} satisfies Record<string, Record<Locale, string>>;

/** Only select fixed copy. Eve labels, service names and arguments can all contain private text. */
export function toolProgress({ name, kind }: Capability, input: CallRequestedData["input"], locale: Locale) {
  const labels = progressLabels;
  if (kind === "agent") return labels.agent[locale];
  if (kind === "skill" || name === "eve__skill") return labels.skill[locale];
  if (name === "publish_site" || name === "site_preview") return labels.site[locale];
  if (name === "send_slack_chart") return labels.chart[locale];
  if (input && typeof input === "object") {
    if (name === "integration_execute" && "actionId" in input && typeof input.actionId === "string" &&
        input.actionId.startsWith("posthog.")) return labels.posthog[locale];
    if (name === "aisa_run" && "calls" in input && Array.isArray(input.calls)) {
      for (const call of input.calls) {
        if (call?.tool === "createImageGeneration") return labels.image[locale];
        if (call?.tool === "createVideoGeneration" || call?.tool === "retrieveVideoGeneration") return labels.video[locale];
        if (call?.tool === "web.search") return labels.web_search[locale];
        if (call?.tool === "web.markdown") return labels.web_fetch[locale];
      }
    }
  }
  if (name === "aisa_run" || name === "site_data") return labels.lookup[locale];
  if (/^(?:connector|integration|mcp)_/.test(name)) return labels.connector[locale];
  return Object.hasOwn(labels, name) ? labels[name as keyof typeof labels][locale] : labels.working[locale];
}
