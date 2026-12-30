import type { Locale } from "./locale";

type TranslatedLocale = Exclude<Locale, "en">;
type LocalizedReason = Record<TranslatedLocale, string>;

// The shared validator also serves agent tools. Translate its existing diagnostic contract only at the UI boundary.
const REASONS: Array<[RegExp, LocalizedReason]> = [
  [/^SKILL.md must start with YAML frontmatter between --- lines$/, {
    zh: "SKILL.md 必须以两行 --- 之间的 YAML 元信息开头。",
    "pt-BR": "SKILL.md deve começar com metadados YAML entre linhas ---.",
    de: "SKILL.md muss mit YAML-Metadaten zwischen zwei „---“-Zeilen beginnen.",
  }],
  [/^frontmatter is not valid YAML:.*$/, {
    zh: "开头的 YAML 格式有误，请检查缩进和标点。",
    "pt-BR": "Os metadados YAML são inválidos. Confira a indentação e a pontuação.",
    de: "Die YAML-Metadaten sind ungültig. Bitte prüfen Sie Einrückung und Zeichensetzung.",
  }],
  [/^frontmatter must be a YAML mapping$/, {
    zh: "开头的 YAML 必须使用键值格式。",
    "pt-BR": "Os metadados YAML devem conter pares de chave e valor.",
    de: "Die YAML-Metadaten müssen Schlüssel-Wert-Paare enthalten.",
  }],
  [/^unexpected frontmatter fields: (.*) \(allowed: (.*)\)$/, {
    zh: "未知的元信息字段：$1；允许的字段：$2。",
    "pt-BR": "Campos de metadados desconhecidos: $1. Campos permitidos: $2.",
    de: "Unbekannte Metadaten-Felder: $1. Zulässige Felder: $2.",
  }],
  [/^frontmatter needs a name$/, {
    zh: "元信息中缺少 name。",
    "pt-BR": "Falta o campo name nos metadados.",
    de: "Das Feld name fehlt in den Metadaten.",
  }],
  [/^frontmatter needs a description$/, {
    zh: "元信息中缺少 description。",
    "pt-BR": "Falta o campo description nos metadados.",
    de: "Das Feld description fehlt in den Metadaten.",
  }],
  [/^name "(.*)" must be 1-64 lowercase letters, digits, and single hyphens, not starting or ending with a hyphen$/, {
    zh: "名称「$1」须为 1–64 个小写字母、数字或单个连字符，不能以连字符开头或结尾。",
    "pt-BR": "O nome “$1” deve ter de 1 a 64 letras minúsculas, números ou hífens isolados, sem hífen no início ou no fim.",
    de: "Der Name „$1“ muss aus 1–64 Kleinbuchstaben, Ziffern oder einzelnen Bindestrichen bestehen und darf nicht mit einem Bindestrich beginnen oder enden.",
  }],
  [/^name "(.*)" must match the folder name "(.*)"$/, {
    zh: "名称「$1」必须与文件夹名「$2」一致。",
    "pt-BR": "O nome “$1” deve corresponder ao nome da pasta “$2”.",
    de: "Der Name „$1“ muss mit dem Ordnernamen „$2“ übereinstimmen.",
  }],
  [/^description is longer than (\d+) characters$/, {
    zh: "description 不能超过 $1 个字符。",
    "pt-BR": "O campo description não pode ultrapassar $1 caracteres.",
    de: "Das Feld description darf höchstens $1 Zeichen lang sein.",
  }],
  [/^license must be a string$/, {
    zh: "license 必须是字符串。",
    "pt-BR": "O campo license deve ser um texto.",
    de: "Das Feld license muss eine Zeichenkette sein.",
  }],
  [/^compatibility must be a string of at most (\d+) characters$/, {
    zh: "compatibility 必须是最多 $1 个字符的字符串。",
    "pt-BR": "O campo compatibility deve ser um texto de até $1 caracteres.",
    de: "Das Feld compatibility muss eine Zeichenkette mit höchstens $1 Zeichen sein.",
  }],
  [/^allowed-tools must be a space-separated string or an array of strings$/, {
    zh: "allowed-tools 必须是以空格分隔的字符串或字符串数组。",
    "pt-BR": "O campo allowed-tools deve ser um texto com itens separados por espaços ou uma lista de textos.",
    de: "Das Feld allowed-tools muss eine durch Leerzeichen getrennte Zeichenkette oder eine Liste von Zeichenketten sein.",
  }],
  [/^metadata must be a mapping$/, {
    zh: "metadata 必须使用键值格式。",
    "pt-BR": "O campo metadata deve conter pares de chave e valor.",
    de: "Das Feld metadata muss Schlüssel-Wert-Paare enthalten.",
  }],
  [/^metadata values must be strings$/, {
    zh: "metadata 的值必须是字符串。",
    "pt-BR": "Os valores de metadata devem ser textos.",
    de: "Die Werte in metadata müssen Zeichenketten sein.",
  }],
  [/^SKILL.md is not valid UTF-8 text$/, {
    zh: "SKILL.md 必须是有效的 UTF-8 文本。",
    "pt-BR": "SKILL.md deve ser um texto UTF-8 válido.",
    de: "SKILL.md muss gültiger UTF-8-Text sein.",
  }],
  [/^"(.*)" is not a path inside the skill \(no absolute paths, drive letters or \.\.\)$/, {
    zh: "路径「$1」不在技能目录内：不允许绝对路径、盘符或 ..。",
    "pt-BR": "O caminho “$1” está fora da pasta da habilidade. Não use caminhos absolutos, letras de unidade ou ...",
    de: "Der Pfad „$1“ liegt außerhalb des Skill-Ordners. Verwenden Sie keine absoluten Pfade, Laufwerksbuchstaben oder „..“.",
  }],
  [/^"(.*)" appears twice$/, {
    zh: "路径「$1」重复。",
    "pt-BR": "O caminho “$1” está duplicado.",
    de: "Der Pfad „$1“ kommt doppelt vor.",
  }],
  [/^there is no SKILL.md:.*$/, {
    zh: "上传内容缺少 SKILL.md；请将一个技能的 SKILL.md 放在顶层。",
    "pt-BR": "Falta SKILL.md. Envie uma habilidade com SKILL.md no nível principal.",
    de: "SKILL.md fehlt. Laden Sie einen Skill mit SKILL.md auf der obersten Ebene hoch.",
  }],
  [/^this upload holds (\d+) skills \((.*)\); upload one skill at a time$/, {
    zh: "上传内容包含 $1 个技能（$2）；请一次上传一个。",
    "pt-BR": "O envio contém $1 habilidades ($2). Envie uma por vez.",
    de: "Dieser Upload enthält $1 Skills ($2). Laden Sie jeweils nur einen Skill hoch.",
  }],
  [/^SKILL.md must be at the top level.*\(found (.*)\)$/, {
    zh: "SKILL.md 必须位于上传内容或唯一文件夹的顶层；当前位于 $1。",
    "pt-BR": "SKILL.md deve estar no nível principal do envio ou de sua única pasta. Encontrado em $1.",
    de: "SKILL.md muss auf der obersten Ebene des Uploads oder seines einzigen Ordners liegen. Gefunden unter $1.",
  }],
  [/^a skill has at most (\d+) files; this has (\d+)$/, {
    zh: "一个技能最多包含 $1 个文件；当前有 $2 个。",
    "pt-BR": "Uma habilidade pode ter até $1 arquivos. Este envio tem $2.",
    de: "Ein Skill darf höchstens $1 Dateien enthalten. Dieser Upload enthält $2.",
  }],
  [/^(.*) is larger than (.*)$/, {
    zh: "$1 超过 $2 的限制。",
    "pt-BR": "$1 ultrapassa o limite de $2.",
    de: "$1 überschreitet das Limit von $2.",
  }],
  [/^a skill holds at most (.*); this holds more$/, {
    zh: "技能总大小不能超过 $1。",
    "pt-BR": "O tamanho total da habilidade não pode ultrapassar $1.",
    de: "Die Gesamtgröße eines Skills darf höchstens $1 betragen.",
  }],
  [/^a ZIP is at most (.*)$/, {
    zh: "ZIP 文件不能超过 $1。",
    "pt-BR": "O arquivo ZIP não pode ultrapassar $1.",
    de: "Eine ZIP-Datei darf höchstens $1 groß sein.",
  }],
  [/^"(.*)" is the name of a built-in skill; change name in SKILL.md$/, {
    zh: "「$1」是内置技能名；请修改 SKILL.md 中的 name。",
    "pt-BR": "“$1” é o nome de uma habilidade integrada. Altere name em SKILL.md.",
    de: "„$1“ ist der Name eines integrierten Skills. Ändern Sie name in SKILL.md.",
  }],
  [/^(?:the file is not a readable ZIP archive|not a ZIP archive)$/, {
    zh: "无法读取 ZIP 文件，请重新打包后上传。",
    "pt-BR": "Não foi possível ler o ZIP. Compacte os arquivos novamente e envie.",
    de: "Die ZIP-Datei konnte nicht gelesen werden. Packen Sie die Dateien neu und laden Sie sie erneut hoch.",
  }],
  [/^the archive has (\d+) entries \(at most (\d+)\)$/, {
    zh: "压缩包包含 $1 个条目，最多允许 $2 个。",
    "pt-BR": "O arquivo contém $1 entradas. O máximo é $2.",
    de: "Das Archiv enthält $1 Einträge. Höchstens $2 sind zulässig.",
  }],
  [/^(.*) is encrypted$/, {
    zh: "$1 已加密；请上传未加密的文件。",
    "pt-BR": "$1 está criptografado. Envie arquivos sem criptografia.",
    de: "$1 ist verschlüsselt. Bitte laden Sie unverschlüsselte Dateien hoch.",
  }],
  [/^(.*) uses compression method (.*); zip it again with standard \(deflate\) compression$/, {
    zh: "$1 使用压缩方式 $2；请用标准 deflate 重新打包。",
    "pt-BR": "$1 usa o método de compressão $2. Compacte novamente com deflate padrão.",
    de: "$1 verwendet die Komprimierungsmethode $2. Packen Sie das Archiv erneut mit Standard-Deflate.",
  }],
  [/^(.*) (?:is an absolute path|points outside the archive)$/, {
    zh: "路径 $1 指向压缩包外，请使用包内相对路径。",
    "pt-BR": "O caminho $1 está fora do arquivo. Use caminhos relativos internos.",
    de: "Der Pfad $1 verweist aus dem Archiv heraus. Bitte verwenden Sie relative Pfade im Archiv.",
  }],
];

const FALLBACK_REASON: LocalizedReason = {
  zh: "文件格式有误，请检查 SKILL.md 和压缩包后重试。",
  "pt-BR": "Formato de arquivo inválido. Confira SKILL.md e o arquivo compactado e tente novamente.",
  de: "Ungültiges Dateiformat. Bitte prüfen Sie SKILL.md und das Archiv und versuchen Sie es erneut.",
};

export function skillErrorText(reason: string, locale: Locale): string {
  if (locale === "en") return reason;
  for (const [pattern, copy] of REASONS) {
    if (pattern.test(reason)) return reason.replace(pattern, copy[locale]);
  }
  // Unknown archive/parser diagnostics remain available in the API, but are not UI copy.
  return FALLBACK_REASON[locale];
}
