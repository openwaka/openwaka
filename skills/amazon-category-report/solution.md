---
category: commerce
setup: aisa
featured: true
order: 4
audiences: [ecommerce]
---

## en

- title: Amazon Category First-Batch Report
- tagline: Explore an Amazon category with one keyword. Compare 100 top products, estimate market size and find price ranges where a new product could compete.
- blurb: Assess demand and competition in an Amazon category.
- deliverable: A category assessment and a product shortlist
- cover: /solutions/amazon-category-report/cover.png
- coverAlt: Sculptural illustration of a blue camping hammock beside pine trees, rising market bars, and a magnifying glass on a white base

### Prompts
- Quick first-batch category check for "camping hammock" on Amazon US. Keep it small: AIsa spend under $0.50, first-batch scope only.
- Run an Amazon US category report for "travel vacuum bags" covering top sellers, pricing tiers, review pain points, and entry margins.
- Analyze the Amazon US "magnetic phone tripod" niche: market concentration, average ratings, and top 3 differentiation opportunities.

### Problem
#### Stop picking Amazon niches from page-one guesswork
Product researchers, private-label sellers, and cross-border sourcing teams spend days copying search results, untangling parent and child ASINs, and stitching spreadsheets before they can tell whether a category is worth entering.

- **Built for sourcing and category teams**: Screen new Amazon niches on a small first-batch budget before committing to samples or tooling.
- **No double-counted variations**: Filters off-category listings and reconciles shared Keepa parent families instead of inflating market totals.
- **Honest about scope and gaps**: Gives clear go/no-go signals up front and flags anything left unchecked instead of guessing missing numbers.

### How it works
#### From one keyword to a verified category audit
1. **Set the keyword and spend cap**: Give Setall a marketplace, keyword, scope, and AIsa budget cap. Setall estimates and quotes paid data calls before running them.
2. **Approve the batch in chat**: Review the exact estimated AIsa cost and click Approve directly in Setall before any paid calls run.
3. **Collect and calculate deterministically**: Scripts filter off-category items, reconcile parent-child structures, and compute revenue, brand share, price bands, and benchmark samples from saved run data.
4. **Send the verdict and the details**: Setall gives a short verdict and what it spent in chat, then sends the full report and a spreadsheet of every product. Profit math or review digging can come next, if you ask.

### What you get
#### What the first-batch report delivers
Here is a real run: a first look at "camping hammock" on Amazon US. Setall sent back a one-page category report and a spreadsheet of the top 100 products, for $0.373 in AIsa data (budget $0.50).

| Section | First-batch report ("camping hammock", Amazon US) | File |
| --- | --- | --- |
| Products analysed | 100 products across the category | first-batch-report.md |
| Monthly market size | ~$2.19M/month (64,283 units) | first-batch-report.md |
| Brand & seller mix | Top 5 brands hold 41.5% of revenue; CN/HK sellers make up 69% | first-batch-report.md |
| Priority price band | $35–50 band (lower review counts; avoid crowded sub-$15 range) | first-batch-report.md |
| Samples to order first | WEKAPO (B073PVYF7C, $39.98), AlphaBeing (B07FYW3BM1, $37.98); optional TIMBER RIDGE (B0BN7XLLY2, $89.99) | first-batch-report.md |
| Actual AIsa spend | $0.373 against $0.50 cap (quoted US$0.3008 up front) | Run summary |
| Explicitly unchecked | Profit, reviews, keywords, compliance; 4 parent-ASIN checks returned empty | first-batch-report.md |
| Full candidate dataset | 47-column CSV ready for Excel or Sheets | top100-candidates-47col.csv |

### FAQ
- **What data sources does this skill use?**
  It runs on Setall's built-in AIsa commerce data (live Amazon listings, Keepa parent-child structures, and optional Stage-2 reviews, keyword competition, and supplier price lookups). You do not need to connect personal marketplace credentials.
- **What is the difference between a first-batch check and a full report?**
  A first-batch check audits market size, brand share, price bands, and benchmark samples under a small budget cap so you can screen categories quickly. When you decide a category is worth continuing, you can supply landed-cost assumptions or run Stage 2 for profit math, 1–3 star reviews, keywords, and compliance.
- **Can I get the report in Chinese or Portuguese for a US keyword?**
  Yes. Setall writes the report and CSV descriptions in the language of your request, even when you research an English keyword on Amazon US.
- **Will Setall spend data credits without asking?**
  No. Setall quotes the estimated AIsa cost for approval before running paid calls, tracks actual spend against your cap, and explicitly lists any unchecked items or empty lookups.

### CTA
- label: Try it in Setall
- heading: Audit your next Amazon category in one chat
- body: Open Setall chat with /amazon-category-report and the camping hammock first-batch prompt prefilled, or swap in your own keyword, marketplace, and budget cap.

## zh

- title: 亚马逊类目首轮评估报告
- tagline: 输入一个关键词，Setall 会分析亚马逊相关类目中排名靠前的 100 款商品。对比市场规模、头部品牌和价格分布，判断还有哪些选品机会。
- blurb: 评估类目规模、竞争和选品机会
- deliverable: 类目评估报告和候选商品清单
- cover: /solutions/amazon-category-report/cover.png
- coverAlt: 白色背景下的立体雕塑插画：蓝色露营吊床与松树旁排列着上升的市场柱状图和放大镜

### Prompts
- 快速首轮排查亚马逊美国站「camping hammock」类目，控制 AIsa 预算在 $0.50 以内，只做首轮排查，给出月销规模、头部占比、主攻价格带和两款对标样品。
- 帮我做一份亚马逊美国站「travel vacuum bags」类目完整报告，涵盖头部格局、价格带、差评痛点和入场利润测算。
- 分析亚马逊美国站「magnetic phone tripod」细分市场，给出头部集中度、核心痛点和差异化切入建议。

### Problem
#### 别再靠首页截图和手工拼表做亚马逊选品
选品经理、亚马逊精品卖家和跨境采购团队，常常要花一两天时间手动拉榜、核对父子体变体、清理无关商品，才能勉强判断一个类目值不值得继续调研。

- **小预算快速筛类目**：下单打样或开模前，先用可控成本做首轮类目排查，判断盘子与切入机会。
- **自动归并父子体变体**：过滤偏题商品并核验 Keepa 父子体结构，避免把同款变体重复算进市场规模。
- **范围与缺口如实交代**：给出结论的同时明确列出哪些项目未查、哪些父体返回为空，绝不补编数字。

### How it works
#### 从一个关键词到可直接拍板的类目排查
1. **定好关键词和预算上限**：告诉 Setall 站点、关键词、排查范围（如只做首轮）和 AIsa 预算上限。发起付费调用前，Setall 会先给报价。
2. **在聊天里点一次批准**：确认预计的数据调用费用，点 Approve 后才开始抓取。
3. **脚本自动汇总口径与对标**：基于落盘数据自动计算类目月销、品牌集中度、价格带格局和首批对标样品，不靠模型手写数字。
4. **发结论和明细**：在聊天里先给一句结论和实际花费，再发完整报告和一张逐款商品的明细表；要算利润或看差评，再接着让它做。

### What you get
#### 首轮排查实际交付什么
下面是一次真实运行：在亚马逊美国站看「camping hammock」这个类目。Setall 发回一份类目判断报告和一张前 100 款商品的明细表，AIsa 数据花费 $0.373（预算 $0.50）。

| 交付项 | 首轮报告结果（亚马逊美国站「camping hammock」） | 文件 |
| --- | --- | --- |
| 覆盖商品数 | 纳入 100 款类目商品完成分析 | first-batch-report.md |
| 类目月销估算 | 约 $2.19M/月（64,283 件） | first-batch-report.md |
| 品牌与卖家结构 | 前 5 大品牌占 41.5% 销售额；中国大陆与香港卖家占 69% | first-batch-report.md |
| 优先主攻价格带 | $35–50 价格带（评论门槛较低，避开拥挤的 $15 以下区间） | first-batch-report.md |
| 首批对标样品 | WEKAPO（B073PVYF7C，$39.98）、AlphaBeing（B07FYW3BM1，$37.98）；可选 TIMBER RIDGE（B0BN7XLLY2，$89.99）测溢价 | first-batch-report.md |
| 实际数据花费 | $0.373（预算上限 $0.50，执行前预估 US$0.3008） | 运行记录 |
| 明确未排查项 | 利润、差评、关键词与合规；另有 4 个 ASIN 的父体核验返回为空 | first-batch-report.md |
| 完整候选明细 | 47 列 CSV 表格，可直接导入表格筛选 | top100-candidates-47col.csv |

### FAQ
- **这份分析的数据从哪里来，需要我自己接亚马逊后台吗？**
  不需要接个人卖家账号。技能直接调用 Setall 内置的 AIsa 电商数据（亚马逊商品与 Keepa 父子体结构，以及二阶段可选的差评、关键词和货源价格查询）。
- **首轮排查和后续深度分析有什么区别？**
  首轮排查控制在极小预算内，快速看清类目规模、头部占比、主攻价格带和首批对标样品；确认值得继续后，再补充到岸成本假设或继续跑利润、1–3 星差评、关键词与合规。
- **调研美国站英文关键词时，报告能直接输出中文吗？**
  可以。报告正文和表头说明默认跟随你的提问语言（中文、英文或巴西葡萄牙语），也可以明确指定输出语言。
- **调用数据会未经同意自动扣费吗？**
  不会。Setall 发起付费调用前会先列出预计费用等你点 Approve，严格遵守预算上限，未核验或返回为空的数据也会如实标明。

### CTA
- label: 在 Setall 中试用
- heading: 用一条消息跑完下一个亚马逊类目排查
- body: 打开 Setall 对话，自动带上 /amazon-category-report 和首轮排查示例指令，换成你自己的关键词、站点和预算上限就能开跑。

## pt-BR

- title: Relatório inicial de categoria Amazon
- tagline: Com uma palavra-chave, a Setall analisa os 100 principais produtos da categoria na Amazon. Compare o tamanho do mercado, as marcas líderes e as faixas de preço.
- blurb: Avalie a demanda e a concorrência na Amazon.
- deliverable: Análise da categoria e seleção de produtos
- cover: /solutions/amazon-category-report/cover.png
- coverAlt: Ilustração escultural de uma rede de camping azul ao lado de pinheiros, barras de mercado crescentes e uma lupa sobre base branca

### Prompts
- Análise inicial rápida de "camping hammock" na Amazon EUA, mantendo o gasto na AIsa abaixo de $0.50, só escopo inicial: receita, marcas líderes, faixa prioritária e duas amostras.
- Gere um relatório completo da categoria "travel vacuum bags" na Amazon EUA com líderes, faixas de preço, dores e margem de entrada.
- Analise o nicho "magnetic phone tripod" na Amazon EUA com concentração de mercado e 3 oportunidades de diferenciação.

### Problem
#### Pare de escolher nichos na Amazon olhando só a primeira página
Equipes de produto, vendedores de marca própria e compradores internacionais passam dias copiando anúncios, separando variações pai-filho e montando planilhas antes de saber se vale continuar pesquisando uma categoria.

- **Triagem rápida com orçamento baixo**: Avalie novos nichos na Amazon com teto de gasto pequeno antes de investir em amostras ou moldes.
- **Sem variações contadas em dobro**: Filtra anúncios fora da categoria e reconcilia famílias pai-filho via Keepa em vez de inflar os totais.
- **Transparente sobre o que ficou de fora**: Entrega o veredito inicial e lista explicitamente os itens não verificados, sem inventar números ausentes.

### How it works
#### De uma palavra-chave à auditoria inicial pronta para decisão
1. **Defina palavra-chave e teto de gasto**: Informe marketplace, termo, escopo inicial e limite de gasto na AIsa. A Setall estima o custo antes de executar chamadas pagas.
2. **Aprove o lote no chat**: Revise o custo estimado e clique em Approve diretamente no Setall antes de executar.
3. **Coleta e cálculo determinísticos**: Scripts filtram itens fora da categoria, reconciliam variações e calculam receita, concentração, faixas de preço e amostras de referência a partir dos dados salvos.
4. **Receba o veredito e os detalhes**: A Setall dá um veredito curto e o gasto no chat, depois envia o relatório completo e uma planilha com cada produto. Conta de lucro ou análise de avaliações vêm depois, se você pedir.

### What you get
#### O que a análise inicial entrega
Veja uma execução real: uma primeira análise de "camping hammock" na Amazon EUA. A Setall enviou um relatório da categoria e uma planilha com os 100 principais produtos, por $0.373 em dados da AIsa (orçamento de $0.50).

| Item | Relatório inicial ("camping hammock", Amazon EUA) | Arquivo |
| --- | --- | --- |
| Produtos analisados | 100 produtos na categoria | first-batch-report.md |
| Tamanho mensal estimado | ~$2.19M/mês (64.283 unidades) | first-batch-report.md |
| Marcas e vendedores | Top 5 marcas somam 41,5% da receita; vendedores CN/HK representam 69% | first-batch-report.md |
| Faixa prioritária | Faixa de $35–50 (menos avaliações; evitar faixa lotada abaixo de $15) | first-batch-report.md |
| Amostras prioritárias | WEKAPO (B073PVYF7C, $39.98) e AlphaBeing (B07FYW3BM1, $37.98); opcional TIMBER RIDGE (B0BN7XLLY2, $89.99) | first-batch-report.md |
| Gasto real na AIsa | $0.373 contra teto de $0.50 (estimativa inicial de US$0.3008) | Resumo da execução |
| Não verificado nesta etapa | Lucro, avaliações, palavras-chave e conformidade; 4 consultas pai-ASIN vieram vazias | first-batch-report.md |
| Base completa | CSV de 47 colunas pronto para Excel ou Google Sheets | top100-candidates-47col.csv |

### FAQ
- **De onde vêm os dados e preciso conectar minha conta da Amazon?**
  Não precisa conectar credenciais de vendedor. A skill usa os dados de e-commerce da AIsa integrados à Setall (anúncios da Amazon, estrutura Keepa e, em etapas seguintes, avaliações, palavras-chave e cotações de fornecedores).
- **Qual a diferença entre a checagem inicial e o relatório completo?**
  A checagem inicial audita receita, concentração de marcas, faixas de preço e amostras de referência com orçamento reduzido. Se o nicho valer a pena, você envia suas premissas de custo ou roda a Etapa 2 para margem, avaliações 1–3 estrelas, palavras-chave e conformidade.
- **Posso pedir o relatório em português pesquisando um termo da Amazon EUA?**
  Sim. A Setall escreve o relatório e as descrições do CSV no idioma do seu pedido, mesmo quando o termo pesquisado está em inglês na Amazon EUA.
- **A Setall consome créditos de dados sem avisar?**
  Não. A Setall apresenta a estimativa de custo para aprovação antes de rodar chamadas pagas, respeita o seu teto e informa claramente qualquer item não verificado.

### CTA
- label: Testar no Setall
- heading: Avalie sua próxima categoria da Amazon em uma conversa
- body: Abra o chat da Setall com /amazon-category-report e o prompt inicial já preenchido, ou troque pela sua palavra-chave, marketplace e limite de orçamento.

## de

- title: Erstbericht zu einer Amazon-Kategorie
- tagline: Geben Sie ein Stichwort ein. Setall prüft die Top 100 Produkte dieser Amazon-Kategorie, bemisst Markt und führende Marken und sagt Ihnen, ob sich der Einstieg lohnt.
- blurb: Geben Sie ein Stichwort ein und sehen Sie, ob sich eine Amazon-Kategorie lohnt.
- deliverable: Eine Go/No-go-Einschätzung zur Kategorie mit Produktkandidaten
- cover: /solutions/amazon-category-report/cover.png
- coverAlt: Plastische Illustration einer blauen Camping-Hängematte neben Kiefern, steigenden Marktbalken und einer Lupe auf einem weißen Sockel

### Prompts
- Kurzer Erstcheck der Kategorie „camping hammock“ auf Amazon US. Halte es klein: AIsa-Ausgaben unter 0,50 $, nur Umfang des Erstlaufs.
- Erstelle einen Amazon-US-Kategoriebericht für „travel vacuum bags“ mit Bestsellern, Preisstufen, Schwachstellen laut Rezensionen und Einstiegsmargen.
- Analysiere die Amazon-US-Nische „magnetic phone tripod“: Marktkonzentration, durchschnittliche Bewertungen und die 3 wichtigsten Chancen zur Differenzierung.

### Problem
#### Schluss damit, Amazon-Nischen nach Vermutungen von Seite eins auszuwählen
Produktrechercheure, Private-Label-Händler und grenzüberschreitende Sourcing-Teams kopieren tagelang Suchergebnisse, entwirren Eltern- und Kind-ASINs und bauen Tabellen zusammen, bevor sie sagen können, ob sich eine Kategorie lohnt.

- **Gebaut für Sourcing- und Kategorieteams**: Prüfen Sie neue Amazon-Nischen mit einem kleinen Budget für den Erstlauf, bevor Sie sich auf Muster oder Formenbau festlegen.
- **Keine doppelt gezählten Varianten**: Filtert Angebote außerhalb der Kategorie heraus und gleicht gemeinsame Keepa-Elternfamilien ab, statt die Marktsummen aufzublähen.
- **Ehrlich bei Umfang und Lücken**: Gibt vorab klare Go/No-go-Signale und kennzeichnet alles Ungeprüfte, statt fehlende Zahlen zu raten.

### How it works
#### Von einem Stichwort zur geprüften Kategorieanalyse
1. **Stichwort und Ausgabenlimit festlegen**: Geben Sie Setall einen Marktplatz, ein Stichwort, den Umfang und ein AIsa-Budgetlimit. Setall schätzt kostenpflichtige Datenabrufe und nennt vor dem Lauf den Preis.
2. **Den Lauf im Chat freigeben**: Prüfen Sie die genauen geschätzten AIsa-Kosten und klicken Sie direkt in Setall auf „Freigeben“, bevor kostenpflichtige Abrufe laufen.
3. **Deterministisch erheben und berechnen**: Skripte filtern Artikel außerhalb der Kategorie heraus, gleichen Eltern-Kind-Strukturen ab und berechnen Umsatz, Markenanteil, Preisbänder und Vergleichsstichproben aus den gespeicherten Laufdaten.
4. **Urteil und Details senden**: Setall gibt im Chat ein kurzes Urteil und seine Ausgaben an und sendet dann den vollständigen Bericht und eine Tabelle mit jedem Produkt. Gewinnrechnung oder Auswertung der Rezensionen können auf Wunsch folgen.

### What you get
#### Was der Erstbericht liefert
Hier ein echter Lauf: ein erster Blick auf „camping hammock“ auf Amazon US. Setall lieferte einen einseitigen Kategoriebericht und eine Tabelle der Top 100 Produkte, für 0,373 $ an AIsa-Daten (Budget 0,50 $).

| Abschnitt | Erstbericht („camping hammock“, Amazon US) | Datei |
| --- | --- | --- |
| Analysierte Produkte | 100 Produkte der Kategorie | first-batch-report.md |
| Monatliche Marktgröße | ca. 2,19 Mio. $/Monat (64.283 Einheiten) | first-batch-report.md |
| Marken- und Verkäufermix | Die Top 5 Marken halten 41,5 % des Umsatzes; Verkäufer aus CN/HK machen 69 % aus | first-batch-report.md |
| Priorisiertes Preisband | Band 35–50 $ (weniger Rezensionen; überfüllten Bereich unter 15 $ meiden) | first-batch-report.md |
| Zuerst zu bestellende Muster | WEKAPO (B073PVYF7C, 39,98 $), AlphaBeing (B07FYW3BM1, 37,98 $); optional TIMBER RIDGE (B0BN7XLLY2, 89,99 $) | first-batch-report.md |
| Tatsächliche AIsa-Ausgaben | 0,373 $ bei 0,50 $ Limit (vorab genannt: 0,3008 $) | Laufzusammenfassung |
| Ausdrücklich nicht geprüft | Gewinn, Rezensionen, Keywords, Compliance; 4 Prüfungen von Eltern-ASINs lieferten nichts | first-batch-report.md |
| Vollständiger Kandidatendatensatz | CSV mit 47 Spalten, bereit für Excel oder Sheets | top100-candidates-47col.csv |

### FAQ
- **Welche Datenquellen nutzt dieser Skill?**
  Er läuft auf den integrierten AIsa-Handelsdaten von Setall (aktuelle Amazon-Angebote, Keepa-Eltern-Kind-Strukturen sowie optional Rezensionen aus Stufe 2, Keyword-Wettbewerb und Abfragen zu Lieferantenpreisen). Sie müssen keine persönlichen Marktplatz-Zugangsdaten verbinden.
- **Was ist der Unterschied zwischen einem Erstcheck und einem vollständigen Bericht?**
  Ein Erstcheck prüft Marktgröße, Markenanteil, Preisbänder und Vergleichsstichproben mit einem kleinen Budgetlimit, damit Sie Kategorien schnell aussieben können. Wenn Sie entscheiden, dass sich eine Kategorie weiterzuverfolgen lohnt, können Sie Annahmen zu den Einstandskosten liefern oder Stufe 2 für Gewinnrechnung, 1- bis 3-Sterne-Rezensionen, Keywords und Compliance starten.
- **Kann ich den Bericht für ein US-Stichwort auf Chinesisch oder Portugiesisch bekommen?**
  Ja. Setall schreibt den Bericht und die CSV-Beschreibungen in der Sprache Ihrer Anfrage, auch wenn Sie ein englisches Stichwort auf Amazon US recherchieren.
- **Gibt Setall Datenguthaben ohne Rückfrage aus?**
  Nein. Setall nennt die geschätzten AIsa-Kosten vor kostenpflichtigen Abrufen zur Freigabe, verfolgt die tatsächlichen Ausgaben gegen Ihr Limit und listet ungeprüfte Punkte oder leere Abfragen ausdrücklich auf.

### CTA
- label: In Setall ausprobieren
- heading: Prüfen Sie Ihre nächste Amazon-Kategorie in einem Chat
- body: Öffnen Sie den Setall-Chat mit /amazon-category-report und dem vorausgefüllten Prompt zum Camping-Hängematten-Erstlauf, oder setzen Sie stattdessen Ihr eigenes Stichwort, Ihren Marktplatz und Ihr Budgetlimit ein.
