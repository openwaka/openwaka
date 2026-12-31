import type { CallRequestedData, Capability } from "eve/events";
import { POPULAR_SERVICES } from "../../lib/connector-popularity";
import { serviceName } from "../../lib/service-name";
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
  chart: { en: "Preparing a chart…", zh: "正在制作图表…", "pt-BR": "Preparando um gráfico…", de: "Erstellt ein Diagramm…" },
  agent: { en: "Working on a subtask…", zh: "正在处理子任务…", "pt-BR": "Executando uma subtarefa…", de: "Bearbeitet eine Teilaufgabe…" },
  working: { en: "Working…", zh: "处理中…", "pt-BR": "Trabalhando…", de: "Arbeitet…" },
} satisfies Record<string, Record<Locale, string>>;

type Labels = Record<Locale, string>;
type Step = keyof typeof progressLabels | Labels;

// Build copy only from local catalog constants. Never pass an ID from Eve to serviceName:
// it formats arbitrary strings, including account names. Stable references also coalesce Slack edits.
const apps = new Map(POPULAR_SERVICES.map(service => {
  const app = serviceName(service);
  return [service, {
    read: { en: `Checking ${app}…`, zh: `正在查 ${app}…`, "pt-BR": `Consultando ${app}…`, de: `Prüft ${app}…` },
    use: { en: `Using ${app}…`, zh: `正在使用 ${app}…`, "pt-BR": `Usando ${app}…`, de: `Nutzt ${app}…` },
  }];
}));

// The public catalog is common to all teams. Only a recent, exact detail lookup can assert a read.
const reads = new Map<string, number>();
const READ_TTL_MS = 5 * 60_000;
const MAX_READS = 1_000;

function actionService(id: unknown) {
  if (typeof id !== "string" || id.length > 200 || !/^[a-z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(id)) return;
  return id.slice(0, id.indexOf("."));
}

export function rememberCatalogAction({ service, actionId, operationType }: Record<string, unknown>) {
  if (typeof actionId !== "string" || typeof service !== "string" || !apps.has(service) || actionService(actionId) !== service) return;
  reads.delete(actionId);
  if (operationType !== "read") return;
  reads.set(actionId, Date.now() + READ_TTL_MS);
  if (reads.size > MAX_READS) reads.delete(reads.keys().next().value!);
}

export function isConnectorTool(name: string) {
  return /^(?:connector|integration|mcp|custom_api)_/.test(name);
}

function appStep(name: string, input: Record<string, unknown>): Step {
  const { actionId, items, service } = input;
  if (input.source !== undefined && input.source !== "oomol") return "connector";
  // Discovery can identify an app before the first Slack edit. Only execution can claim a read.
  if (name === "integration_search" || name === "connector_search_actions" || name === "connector_list_actions") {
    return typeof service === "string" ? apps.get(service)?.use ?? "connector" : "connector";
  }
  if (name === "integration_describe" || name === "connector_get_action") {
    const ids = name === "connector_get_action" ? [actionId] : input.actionIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 20) return "connector";
    const id = actionService(ids[0]);
    if (!id || (service !== undefined && service !== id) || !ids.every(item => actionService(item) === id)) return "connector";
    return apps.get(id)?.use ?? "connector";
  }
  if (name !== "integration_execute" && name !== "connector_execute_action" && name !== "connector_execute_batch") return "connector";
  if (items !== undefined) {
    // Batches are outgoing actions or file changes on one service.
    if (actionId !== undefined || typeof service !== "string" || !Array.isArray(items) || items.length < 2 || items.length > 20 ||
        !items.every(item => actionService(item?.actionId) === service)) return "connector";
    return apps.get(service)?.use ?? "connector";
  }
  const id = actionService(actionId);
  if (!id || typeof actionId !== "string" || (service !== undefined && service !== id)) return "connector";
  const app = apps.get(id);
  if (!app) return "connector";
  return (reads.get(actionId) ?? 0) > Date.now() ? app.read : app.use;
}

/** Eve labels, service names and arguments can all contain private text. Only select prepared copy. */
export function toolProgressStep({ name, kind }: Capability, input: CallRequestedData["input"]): Step {
  const labels = progressLabels;
  if (kind === "agent") return "agent";
  if (kind === "skill" || name === "eve__skill") return "skill";
  if (name === "publish_site" || name === "site_preview") return "site";
  if (name === "send_slack_chart") return "chart";
  if (isConnectorTool(name)) {
    return input && typeof input === "object" ? appStep(name, input as Record<string, unknown>) : "connector";
  }
  if (input && typeof input === "object") {
    if (name === "aisa_run" && "calls" in input && Array.isArray(input.calls)) {
      for (const call of input.calls) {
        if (call?.tool === "createImageGeneration") return "image";
        if (call?.tool === "createVideoGeneration" || call?.tool === "retrieveVideoGeneration") return "video";
        if (call?.tool === "web.search") return "web_search";
        if (call?.tool === "web.markdown") return "web_fetch";
      }
    }
  }
  if (name === "aisa_run" || name === "site_data") return "lookup";
  return Object.hasOwn(labels, name) ? name as keyof typeof labels : "working";
}

export function stepLabels(step: Step) {
  return typeof step === "string" ? progressLabels[step] : step;
}

export function toolProgress(capability: Capability, input: CallRequestedData["input"], locale: Locale) {
  return stepLabels(toolProgressStep(capability, input))[locale];
}
