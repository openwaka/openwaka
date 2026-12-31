import type { Locale } from "./locale";

const en = {
  heading: "Automation templates", intro: "Pick a routine. Setall will ask what to check, when to run it and where to send the result.",
  browse: "Browse templates", custom: "Custom", templates: "Templates", search: "Search templates", clear: "Clear", category: "Category",
  categories: { all: "All categories", "team-ops": "Team operations", "sales-growth": "Sales and growth", engineering: "Engineering", personal: "Personal" },
  empty: "No matching templates", team: "Team", personal: "Personal", installed: "Installed", back: "All templates",
  does: "What it does", tools: "Works with", builtIn: "No connection needed", cadence: "Suggested schedule",
  install: "Install", connect: (name: string) => `Connect ${name}`, skip: "Skip this tool", check: "Check connection",
  teamNote: "Use a team connection. Any member can add one.", setup: "Set up automation", rerun: "Rerun setup",
  started: "One step left: send this message", next: "Answer Setall’s questions and it sets up the automation. It may ask you to approve it first.",
  web: "Continue in Web chat", slack: "Open in Slack", paste: "Copy this message and paste it into a DM to Setall.",
  done: "Done", failed: "Couldn’t load templates.", retry: "Retry", saveError: "Couldn’t start setup. Try again.",
};

export const templateCopy: Record<Locale, typeof en> = {
  en,
  zh: {
    heading: "自动化模板", intro: "选一项日常工作，Setall 会问你要检查什么、何时执行、结果发到哪里。",
    browse: "浏览模板", custom: "自定义", templates: "模板", search: "搜索模板", clear: "清除", category: "分类",
    categories: { all: "全部分类", "team-ops": "团队协作", "sales-growth": "销售与增长", engineering: "研发", personal: "个人" },
    empty: "没有匹配的模板", team: "团队", personal: "个人", installed: "已安装", back: "全部模板",
    does: "任务内容", tools: "推荐工具", builtIn: "无需连接工具", cadence: "建议时间",
    install: "安装", connect: name => `连接 ${name}`, skip: "跳过此工具", check: "检查连接",
    teamNote: "请使用团队账号，任何成员都可以添加。", setup: "设置任务", rerun: "重新设置",
    started: "还差一步：发送这条消息", next: "回答 Setall 的问题后，它就会创建任务，有时会先请你批准。",
    web: "在网页聊天中继续", slack: "在 Slack 中打开", paste: "复制这条消息，粘贴到与 Setall 的私聊中。",
    done: "完成", failed: "模板加载失败。", retry: "重试", saveError: "无法开始设置，请重试。",
  },
  "pt-BR": {
    heading: "Modelos de automação", intro: "Escolha uma rotina. O Setall vai perguntar o que verificar, quando executar e onde enviar o resultado.",
    browse: "Ver modelos", custom: "Personalizar", templates: "Modelos", search: "Buscar modelos", clear: "Limpar", category: "Categoria",
    categories: { all: "Todas as categorias", "team-ops": "Operações da equipe", "sales-growth": "Vendas e crescimento", engineering: "Engenharia", personal: "Pessoal" },
    empty: "Nenhum modelo encontrado", team: "Equipe", personal: "Pessoal", installed: "Instalado", back: "Todos os modelos",
    does: "O que faz", tools: "Funciona com", builtIn: "Dispensa conexão", cadence: "Horário sugerido",
    install: "Instalar", connect: name => `Conectar ${name}`, skip: "Pular esta ferramenta", check: "Verificar conexão",
    teamNote: "Use uma conta da equipe. Qualquer membro pode adicioná-la.", setup: "Configurar automação", rerun: "Refazer configuração",
    started: "Falta um passo: envie esta mensagem", next: "Responda às perguntas do Setall e ele cria a automação. Às vezes, ele pede sua aprovação antes.",
    web: "Continuar no chat web", slack: "Abrir no Slack", paste: "Copie e cole esta mensagem em uma conversa direta com o Setall.",
    done: "Concluir", failed: "Não foi possível carregar os modelos.", retry: "Tentar novamente", saveError: "Não foi possível iniciar. Tente novamente.",
  },
  de: {
    heading: "Automatisierungsvorlagen", intro: "Wähle einen Ablauf. Setall fragt, was wann geprüft werden soll und wohin das Ergebnis geht.",
    browse: "Vorlagen ansehen", custom: "Eigene Automatisierung", templates: "Vorlagen", search: "Vorlagen suchen", clear: "Löschen", category: "Kategorie",
    categories: { all: "Alle Kategorien", "team-ops": "Teamorganisation", "sales-growth": "Vertrieb und Wachstum", engineering: "Entwicklung", personal: "Persönlich" },
    empty: "Keine passenden Vorlagen", team: "Team", personal: "Persönlich", installed: "Installiert", back: "Alle Vorlagen",
    does: "So funktioniert es", tools: "Funktioniert mit", builtIn: "Keine Verbindung nötig", cadence: "Zeitvorschlag",
    install: "Installieren", connect: name => `${name} verbinden`, skip: "Tool überspringen", check: "Verbindung prüfen",
    teamNote: "Verwende ein Teamkonto. Jedes Mitglied kann es hinzufügen.", setup: "Automatisierung einrichten", rerun: "Erneut einrichten",
    started: "Noch ein Schritt: Sende diese Nachricht", next: "Beantworte die Fragen von Setall, dann richtet es die Automatisierung ein. Manchmal bittet es vorher um deine Freigabe.",
    web: "Im Webchat fortfahren", slack: "In Slack öffnen", paste: "Kopiere diese Nachricht in eine Direktnachricht an Setall.",
    done: "Fertig", failed: "Vorlagen konnten nicht geladen werden.", retry: "Erneut versuchen", saveError: "Einrichtung fehlgeschlagen. Versuche es erneut.",
  },
};
