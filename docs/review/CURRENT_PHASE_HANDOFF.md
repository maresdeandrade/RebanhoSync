# Handoff atual — Fase 24 / Release Readiness Baseline

Atualizado em: 2026-11-27

Status: **Fase 24 ativa; #303 integrada; #304 integrada e publicada; frente produto–classe encerrada; produto em desenvolvimento, sem homologação operacional ampla declarada**
Próxima fase: **Fase 24 — mantida; consolidação local do Grupo B, sem iniciar J11.** Implementação, curadoria e publicação produto–classe permanecem encerradas, sem nova certificação automática.
Baseline integrada confirmada: `main@218add678eeb25114f4ec9f140668bfb1d4eb46a` (merge #320); J06–J10 integradas. Grupo B permanece em consolidação local, sem publicação. #303/#304 integradas; gate da entrega produto–classe preservado.
Baseline autoritativo de saída da Fase 24.0: `main@93c3d1dd8401488139454c69c2a6595ae46abaa5`
Baseline de fechamento da F24.2: `main@41ffd254251bdcbf7ce440da9431ada2dfeaf993`
Baseline auditada para o closeout da F24.3: `main@ddd1ba3c2a5fb8055027723c0b9b3c83abe449d5`
Baseline auditada da F24.4A: `main@fd746a2b73946f5609afd1b23575a94e4346d115`
Baseline auditada da F24.4B: `main@dcece696deb1f7aa81cf5a0941aec9257239c317`
F24.4C integrada pelo PR #169 em `main@3b7ac50ed878d8d8d4b88874ad98c9d98816149b` em 2026-09-27
F24.4D integrada pelo PR #170 em `main@79d2a8fce0de08583ead1b8a5bee0e1b43865cae` em 2026-09-29
Baseline auditada de abertura da F24.4E: `main@4bfae54612be67ef5bb2502e4d79862c3517baf9`
Decisão: **F24.4, F24.5 e F24.6A1 CLOSED / INTEGRATED no escopo certificado; F24.6 ACTIVE**
Baseline de abertura da Fase 23: `origin/main@0ede06b277d256cd03abac6c4c26f23e49b5c2f0`
Head integrado da Fase 23: `f1beae045e95f6133b07dd60534aaa52f544b2ea`
Merge commit da Fase 23 (PR #134): `28ee328e92b3cbaf4876cca170eb80e561facafe`
Baseline de abertura da Fase 22: `origin/main@b110f0a566d9aa99c83769032d6b7ffdc7956c01`
Baseline de abertura da Fase 20: `main@5dc7195e5b0d96eee74a9512317a2b30b9c21a58`
Baseline de abertura da Fase 19: `main@b07a1252a6436a413f9562a7f9079269cb49d026`
Commit integrado da Fase 17: `797f84d3aa49f424bf0b6ca013e416c61f24c41e`
Fase anterior: **Fase 22 — Eficiência Produtiva e Econômica (CLOSED)**
Fase atual: **Fase 24 — Release Hardening / Scale Readiness**

## Continuidade J06–J10 — 01/12/2026

J06 a J10 estão integradas, e `main@218add678eeb25114f4ec9f140668bfb1d4eb46a`
inclui também o merge da #320 (membros e recuperação de senha). A seção J07 abaixo registra o estado anterior à integração;
#312 foi integrada em `6c849142be44a25b0c0abf4001aaeba3ce54b4b1`, #313 em
`33255c5b15db13493fb6d20840e24a969c525c1f` e #317 em
`f4030c21c28ce008f296d65c50dd5ceabf5645eb`. A #311 foi integrada em
`e49be5722e36c9379d4c00c43f4021d9864ea2e4`.

O inventário somente de leitura do banco local persistente das jornadas tem 85
migrations registradas e não inclui `20261128000000` e `20261129050100`
(membros/convites), `20261130005013` (J10) nem `20261201041713` (Grupo B).
A lista não comprova o estado de outros ambientes.
A consolidação do Grupo B é um patch local sobre essa baseline; não implica
integração, implantação ou início da J11. Publicação automática deve permanecer
suspensa conforme o contexto de continuidade; verificar a configuração antes de integrar. A futura implantação exige
conferir colisões e ciclos existentes e coordenar banco, Edge e frontend.

### Grupo B — consolidação local

O patch local resolve B-01/B-02 com chave de identificação por fazenda no
PostgreSQL e Dexie, proteção genealógica e tratamento de dependências de
importação. B-03 preserva rejeições e distingue a revisão humana da aplicação
confirmada; fila e obrigações continuam independentes. B-04/B-05/B-08 cobrem
erros e resultados por linha, histórico local Dexie v42, normalização e nomes
ambíguos. B-06/B-09 distinguem carregamento, vazio e cobertura e melhoram a
rolagem do diálogo coletivo. B-07 atualiza este handoff e os contratos de
animais e sync. Alterações permanecem não commitadas e não implantadas.

A validação em stack Supabase descartável aplicou todas as migrations e executou
concorrência, isolamento e baseline funcional com a #320. Antes da atualização
da base, a suíte focal de 22 arquivos passou 183 testes; após a #320, 37 testes
de membros, recuperação e ownership passaram. A revisão independente encontrou e acompanhou correções de
ownership, troca de fazenda, ACK e apresentação. O build em desenvolvimento
passou; build de produção com backend local foi bloqueado pelo guard esperado.
A implantação futura exige inspecionar dados e perfis preservados, suspender
operações e coordenar as migrations pendentes de membros/convites, J10 e Grupo B
em ordem, seguidas de verificação, Edge e frontend, sem assumir que o banco
das jornadas ou outros ambientes já foram atualizados.

## J07 — Importação coletiva — 27/11/2026

A [PR #312](https://github.com/maresdeandrade/RebanhoSync/pull/312) está aberta na
branch `codex/j07-collective-import`. Baseline da jornada:
`8c26f61c3edc8d40a7f4ea569eabe619a1962379`; entrega J07:
`88eadbd841cefc06f087bceb6a7e5ed13d8c05ed`; correção da fixture:
`2d85fea61a1463b6a4e20a09439388aa4817856f`.

Fatos confirmados:

- importação genealógica ordena progenitores antes das crias antes da formação dos chunks;
- unicidade normalizada possui proteção transacional local por `fazenda_id`;
- rejeições são reconciliadas pela operação exata — fazenda, gesto e identificador da operação —
  mantendo a auditoria da rejeição original;
- importação parcial preserva chunks já aplicados e usa identidade determinística em retry/replay;
- origem cadastral `compra` não cria Evento comercial artificial;
- a Fazenda Horizonte terminou a jornada sintética com 31 animais, quatro lotes e quatro pastos,
  totalizando 100 hectares.

A validação local executou 51 testes J07 e, após o bloqueio da CI, a correção da fixture
passou em 15 testes diretamente relacionados (15/15 em dois arquivos). O HEAD
`2d85fea61a1463b6a4e20a09439388aa4817856f` passou `Required validation`; a branch recebeu
localmente `origin/main` em `e49be5722e36c9379d4c00c43f4021d9864ea2e4` para resolver
conflitos, portanto o HEAD combinado precisa de nova CI após publicação.

Ressalvas não bloqueantes da fase: colisões normalizadas concorrentes entre dispositivos não
foram certificadas remotamente; cold start totalmente offline não passou porque o app shell
não estava disponível sem rede. PWA, service worker, migrations, RLS, RPC e sync-batch não
foram alterados. A pendência de cold start pertence à J29. Não houve merge da PR #312 ou
início da J08.

Em paralelo, a [PR #311](https://github.com/maresdeandrade/RebanhoSync/pull/311),
`fix: clarify farm setup and synchronization status`, foi integrada pelo merge
`e49be5722e36c9379d4c00c43f4021d9864ea2e4`. Ela não integra o diff da J07 e não
certifica nem altera os limites remotos da Importação V2.

## Integração J04 e Bloco 1 — 21/11/2026

Bloco 1 J01–J05 consolidado e corrigido localmente sobre a worktree J04 não integrada;
escopo e evidência focal no [estado atual](../context/PROJECT_STATUS.md#estado-atual),
contrato da guarda e perfil em [Supabase RLS](../technical/SUPABASE_RLS.md#regras-de-rls).
A matriz integral e a priorização de UX ficam em `.work/block1/`, sem duplicação aqui.
Migrations J04 e `20261121023104` somente locais; publicação remota não executada.
J06 não iniciada. Alterações documentais preexistentes da worktree original foram preservadas.

O [inventário documental e evidência de integração](./evidence/BLOCK1_INTEGRATION_20261121.json)
registra documentos alterados/preservados, baseline e verificações. O [índice operacional](../manuals/USER_MANUAL_INDEX.md)
reúne os cinco capítulos novos e os manuais anteriores, com disponibilidade local explícita.
As 12 recomendações de UX continuam candidatas; recovery ausente, rascunhos e tema
dinâmico não foram implementados por documentação. Não há impedimento demonstrado
do Bloco 1 para planejar J06 no ambiente local validado; sua execução exige tarefa própria.
O ambiente remoto ainda não contém as duas correções SQL, portanto o gate local não
autoriza homologar J06 nele nem afirmar correções publicadas.

## Consolidação pós-304 — 20/11/2026

Snapshot da entrega produto–classe, anterior à consolidação J04/Bloco 1 acima. A [#304](https://github.com/maresdeandrade/RebanhoSync/pull/304) encerrou implementação, curadoria e publicação da correspondência produto–classe, após a integração da #303. A publicação técnica em produção não equivale à homologação operacional ampla do produto e não reabre ou amplia os recortes certificados da Fase 24.

| Resultado confirmado na entrega | Estado |
| --- | --- |
| Produtos comerciais ativos preservados | 39 |
| Produtos classificados / associações ativas | 33 / 37 |
| Classes técnicas aprovadas | 8 |
| Itens de protocolo / grupos com produtos disponíveis | 13/13 / 4/4 |
| Produtos fora da taxonomia atual | 6, sem impedimento cadastral |
| Migrations aplicadas pelo fluxo normal, sem repair | `20261116010000`, `20261120045339`, `20261120090000` |
| Frontend / Edge | Commit integrado `ce304edb` / `sync-batch` v31 ativa, com JWT |
| Pull pós-publicação no aplicativo | 37 vínculos sincronizados para o Dexie local |

A relação N:N persistente `sanitario_produto_class_links_v2` é a fonte de verdade da classificação técnica, com Dexie v37 e pull-only. Seleção, writers, validação remota e snapshots usam essa relação; histórico consulta a evidência factual preservada. Categoria comercial, nome ou metadados candidatos não substituem associação validada. `executed_fact`, snapshots e fatos históricos permanecem preservados; classificação não autoriza dose, espécie, via, carência ou execução prospectiva. Os seis produtos fora das classes atuais não foram bloqueados cadastralmente.

Evidência detalhada: [artefato canônico de publicação](./evidence/SANITARIO_PRODUCT_CLASS_PUBLICATION_20261120.json) e [CI obrigatório da #304](https://github.com/maresdeandrade/RebanhoSync/actions/runs/44699301508). Contagens, RLS/ACL e hashes de produtos e regras clínicas foram conferidos na entrega; a validação remota foi não destrutiva, sem eventos fictícios em fazendas reais. Essas evidências são reaproveitadas, não reexecutadas nesta atualização documental.

**Encerramento e limites:** gate da entrega **READY**; não resta implementação, curadoria ou publicação produto–classe pendente. A reconciliação backend abaixo é um recorte autorizado e separado, sem ampliar a homologação operacional. F24.6 continua ativa; F24.6A2 não iniciada, F24.7/F24.8, GATE-03 e certificações anteriores mantêm seus limites. Não foi definida próxima frente de desenvolvimento.

## Reconciliação backend e J01 — 20/11/2026

### Reconciliação remota

Projeto confirmado: `zqloazqzhwauamcejmuz` (`RebanhoSync`), `ACTIVE_HEALTHY`, PostgreSQL 17.11. O inventário inicial e o dry-run listaram exatamente estas cinco migrations autorizadas: `20261115150000_sanitary_protocol_adoption_v1`, `20261116033209_sanitario_assessment_enum_v1`, `20261116033214_sanitario_assessment_core_v1`, `20261116170000_sanitary_strategic_calendar_v1` e `20261116211358_sanitary_agenda_open_identity_v1`.

Antes da aplicação, a instalação completa de 83 migrations e o caminho incremental equivalente (todas exceto as cinco, seguido das cinco em ordem) convergiram em funções/ACLs, policies, triggers e constraints. As provas focais de avaliação factual, calendário estratégico e identidade aberta da Agenda passaram, assim como o validador funcional de baseline (RLS por papel, FKs cross-tenant, replay, inventário e sync-batch). A aplicação remota foi executada por `supabase db push --linked --include-all --skip-vault --yes`, sem repair, reset ou SQL manual; as cinco foram aplicadas sem erro.

Pós-aplicação, `supabase migration list --linked` mostrou Local=Remote para o histórico, incluindo as cinco versões. Funções, grants, RLS, policies e constraint de avaliação foram encontrados no remoto. `sync-batch` permaneceu ativa na versão 31 com JWT; não houve redeploy. O catálogo produto–classe permaneceu com 37 vínculos. As 7 linhas de `sanitario_agenda_v2` (criadas em 20/10/2026) e 3 eventos sanitários (criados em 21/10/2026) eram anteriores à aplicação e foram preservados; as cinco migrations não contêm criação de agendas/eventos.

Recuperação: migrations forward-only; não há rollback/reset remoto autorizado. Em erro, a estratégia é interromper, registrar migration/erro e não executar `migration repair` ou SQL improvisado.

### J01 local

O frontend foi executado contra `http://127.0.0.1:54321`, sem chave privilegiada, usando Chromium local e configuração temporária em `.work`. J01 passou em desktop 1440×900 e mobile 390×844: primeiro contato sem sessão, validação de login e cadastro, cadastro de conta sintética, erro de senha, login/continuidade de sessão, logout e bloqueio de rota protegida. Nenhuma fazenda foi criada; a conta sintética foi preservada para continuidade de J02, sem persistir senha ou token.

Limitações observadas: não existe recuperação de senha exposta na UI de Login, portanto o cenário de recovery não foi aprovado; ocorreu `400`/`ERR_ABORTED` no request de logout global, embora a sessão tenha sido descartada o suficiente para bloquear a rota protegida. O preparo de homologação exclusiva não foi provisionado e a validação do empacotador falhou por `CANONICAL_HASH_MISMATCH`; nenhuma operação remota foi executada por esse script. Naquele snapshot de J01, J02–J30 ainda não haviam sido iniciadas; a continuidade J02–J05 está na consolidação do Bloco 1 acima.

## Consolidação pós-302 e validação da 303 — 19/11/2026

**Snapshot histórico — SUPERSEDED pela consolidação pós-304 acima.** As referências à #303 aberta, à curadoria como próxima ação e à ausência de publicação descrevem 19/11/2026, não pendências vigentes. As evidências e contagens históricas abaixo permanecem preservadas; código e migrations ativas mantêm precedência factual.

| Entrega | Estado confirmado | Resultado e evidência |
| --- | --- | --- |
| #295–#299 | Integradas | P33/contrato v14, upgrades de telemetria/fontes e fixtures históricas corrigidos. A falha P33 relatada em #294 foi superada. |
| #300 | Integrada em `2d639cc3` | Correções da Agenda e seleção sanitária B19, com guards de classe técnica e vínculo de catálogo. |
| [#302](https://github.com/maresdeandrade/RebanhoSync/pull/302) | Integrada em `175e9dee`; head `79890ce2` | Protocolos da Fazenda, monitoramento ON/OFF, avaliação factual e correções append-only, controle individual 5-7-9/5-6-9 e unicidade transacional de Agenda. Junho permanece contextual, sem materialização. |
| [#303](https://github.com/maresdeandrade/RebanhoSync/pull/303) | Validada por CI, PR aberta e ainda não integrada; head `2dcdded1` | Produto opcional somente entre opções tecnicamente compatíveis; avaliações sem tratamento independentes de produto; dose planejada apenas com aplicabilidade técnica demonstrada; demanda original separada da demanda restante após execução parcial; consumo e perdas desconhecidos não são interpretados como zero. Composição com #300/#302 preservada. |

**Evidências reaproveitadas, não reexecutadas nesta reconciliação documental:**

- #302: [gate completo](https://github.com/maresdeandrade/RebanhoSync/actions/runs/44235602178) com 5.481 testes aprovados, 61 ignorados, lint/build/Fallow obrigatório aprovados. Comparação TypeScript daquela entrega: 232 diagnósticos preexistentes, sem regressão identificada; não é typecheck global limpo.
- #301: [check obrigatório](https://github.com/maresdeandrade/RebanhoSync/actions/runs/44305306397) e [gate completo](https://github.com/maresdeandrade/RebanhoSync/actions/runs/44305287559) aprovados no mesmo head: 5.509 testes aprovados, 61 ignorados; 541 arquivos aprovados, cinco ignorados; lint/build/Fallow obrigatório, integridade e gates documentais aprovados.
- #301: regressões de perdas e execução coletiva reproduzidas antes da correção. Testes e fixtures de IndexedDB, vínculo V2 e reatividade do inventário alinhados ao contrato ativo, preservando referências históricas. Baseline funcional Supabase 5/5 e harness HTTP 11/11 em stack novo, exclusivo e descartável; nenhum backend existente foi usado nessas provas. Typecheck global não reexecutado nessa conclusão.

**Continuidade:** o núcleo funcional não exige nova fase ou reimplementação sanitária. A ação imediata é a curadoria dirigida do catálogo e a preparação da baseline limpa; a integração da #303 ainda não ocorreu. Exceções C02/C03 são individualizadas e dependem dos produtos/contextos necessários; não repetir a curadoria dos 39. Escala ampliada, Capacitor, hardware e site comercial são evoluções condicionadas ao escopo de produto. F24.6A2 não iniciada; F24.7/F24.8 e GATE-03 conservam seus recortes de homologação, sem equivaler a funcionalidades ausentes.

**Limites:** sem produção operacional declarada e sem requisito de clientes legados inexistentes. Integridade de fatos, snapshots, recibos e operações pendentes reais permanece obrigatória. Não houve nova consulta, migration ou ativação remota; o inventário de backend de 13/11 é histórico, inclusive a antiga contagem de dez migrations pendentes, que não deve orientar aplicação atual sem novo levantamento autorizado. Disponibilização remota exige autorização própria e não impede conclusão local.


> Snapshot histórico anterior às integrações #295–#302 e à validação final da #301; não representa a pendência atual de P33 ou do CI.

## Reconciliação sanitária — snapshot pós-#294

| PR integrado | Merge | Recorte comprovado |
| --- | --- | --- |
| [#290](https://github.com/maresdeandrade/RebanhoSync/pull/290) | `e6153e0c` | Correções UX da Central Sanitária; evidência V01 impressa permanece insuficiente para comprovar produto, dose ou horário factual. |
| [#291](https://github.com/maresdeandrade/RebanhoSync/pull/291) | `fab6c5ec` | Correções de convergência e recovery da Agenda Sanitária V3. |
| [#292](https://github.com/maresdeandrade/RebanhoSync/pull/292) | `0b7be92b` | Atualização de fixtures sanitárias e remoção de código não utilizado. |
| [#293](https://github.com/maresdeandrade/RebanhoSync/pull/293) | `a43ee9f6` | Aposenta `sanitario-reconcile` no código; inclui ajustes de testes preexistentes de fechamento e pull. A função remota não foi removida. |
| [#294](https://github.com/maresdeandrade/RebanhoSync/pull/294) | `f543bb6b` | Resolve e valida o intervalo de commits para `pull_request`, `merge_group` e `workflow_dispatch`; o gate final manual recebe `base_sha` obrigatório. |

O preflight anterior reconstruiu as 75 migrations em PostgreSQL descartável; a comparação dirigida dos catálogos remotos com as primeiras 65 não demonstrou incompatibilidade material. O harness HTTP isolado da mesma baseline exercitou Auth, `sync-batch`, planejamento e execução V3, colaboração, RLS e replay, com 11 testes aprovados; seus resultados não certificam o ambiente remoto. Em 13/11, o dry-run ligado ao projeto `zqloazqzhwauamcejmuz` listou as dez migrations de `20261030120000` a `20261110193000`; o inventário registrou 65 aplicadas, `sync-batch` v29, `sanitario-reconcile` v5 e gates desligados. Esse é um snapshot, não uma reconfirmação futura.

A [validação global 43491293594](https://github.com/maresdeandrade/RebanhoSync/actions/runs/43491293594) sobre `f543bb6b` executou até o teste P33: 4.138 aprovados, um falho e 59 ignorados. O teste tentou validar artefato histórico v13 com o contrato canônico v14; a correção local cria projeção sintética em memória, preserva o arquivo histórico e passou 8 testes dirigidos. **A correção ainda não está integrada neste snapshot; o CI global precisa ser repetido sobre a `main` integrada.** O preflight remoto permanece `NOT READY`; não houve remoção remota, migration, deploy ou ativação de gate nesta continuidade.

Após integração e aprovação integral do CI, a sequência de implantação exige autorização explícita: retirar a função remota aposentada, aplicar as dez migrations após novo dry-run e publicar `sync-batch` da mesma baseline, seguidos de verificações remotas com gates desligados. Sucesso factual/colaboração sujeito ao gate não pode ser certificado no remoto com o gate desligado. Compatibilidade do backend não comprova homologação factual V01, seleção de produtos de Brucelose ou apresentação da Agenda no menu geral.

## Central Sanitária — integrações até #287

Baseline do snapshot detalhado até #287, confirmada em 11/11/2026: `main@2f5d74a36666b14893ae904089f19b2cf86c8ef7`. A baseline indicada para a Etapa 3 é `main@75d2dca03948f8193d5e84631de69ee0f6b0873a` (#288), sem reconfirmação remota nesta atualização. **CLOSED / INTEGRATED** para os incrementos abaixo; não para certificação sanitária completa ou rollout.

| Entrega | Merge confirmado | Recorte integrado |
| --- | --- | --- |
| [#273](https://github.com/maresdeandrade/RebanhoSync/pull/273), [#275](https://github.com/maresdeandrade/RebanhoSync/pull/275) e [#277](https://github.com/maresdeandrade/RebanhoSync/pull/277) | `cf544d30`, `7a8de861`, `10814cc1` | Catálogo reativo/offline, contexto operacional por animal e correção do episódio histórico da Agenda. |
| [#278](https://github.com/maresdeandrade/RebanhoSync/pull/278) e [#279](https://github.com/maresdeandrade/RebanhoSync/pull/279) | `7824a0b8`, `9bb7877d` | Descoberta contextual, perspectivas Por animal/Por protocolo, cinco grupos operacionais e revisão da data planejada. |
| [#280](https://github.com/maresdeandrade/RebanhoSync/pull/280) e [#281](https://github.com/maresdeandrade/RebanhoSync/pull/281) | `df6503d3`, `db4c2f21` | Navegação responsiva, ações contextuais, campos pertinentes por regra, prévia agrupada por identidade/versões/motivo exato e detalhes dos cartões consolidados. |
| [#285](https://github.com/maresdeandrade/RebanhoSync/pull/285) | `9500ef1b` | Remove geração automática de Agenda Sanitária, preserva planejamento manual e integra a admissão/execução factual V3 com os respectivos limites de sync e backend. |
| [#286](https://github.com/maresdeandrade/RebanhoSync/pull/286) | `cd41ce22` | Endurece a triagem proativa com datas civis locais, classificação por data planejada, agrupamento incremental e expansão paginada. |
| [#287](https://github.com/maresdeandrade/RebanhoSync/pull/287) | `2f5d74a3` | Adiciona seleção coletiva além dos registros renderizados, prévia explícita e integração triagem → resolução → writer manual → Dexie; o planejamento não cria Evento, estoque ou carência. |

O [manual da Central](../manuals/screens/SANITARIO.md#central-sanitária-e-filtros) reflete as abas reais e os limites offline. O #287 preserva a separação entre triagem derivada, Agenda-intenção e Evento factual; a seleção coletiva opera sobre o conjunto filtrado, e a confirmação é o limite da escrita local. As validações focadas registradas nos PRs passaram; a integração do PR #287 foi confirmada no merge `2f5d74a3`. Isso não equivale a homologação de V01 real, entrega dos protótipos finais, convergência remota geral ou rollout. Não repetir provas históricas nesta reconciliação documental.

**Etapa 3 — READY WITH CAVEAT (evidência local; `dae55abf`; integrada pela PR #289):** o fluxo local percorreu Triagem → Agenda manual → Evento → leitura local; o marcador de confirmação do cenário integrado foi simulado. O harness HTTP separado passou 10/10; a bateria focal passou 94/94 antes do ajuste exclusivo de cleanup e, após esse ajuste, a suíte de triagem passou 15/15. `tsc --noEmit` e ESLint passaram; `tsc --build` manteve zero delta contra o baseline (958 diagnósticos em ambos); os avisos Prettier eram preexistentes e as linhas modificadas foram conferidas. A PR #289 foi integrada no merge `94121a216`; validação obrigatória e Vercel SUCCESS, Supabase Preview SKIPPED. Não houve alteração de migration/RLS/RPC; F24.7/F24.8, homologação operacional real e rollout não estão certificados/comprovados.

## Etapa 4 — Homologação UX dirigida da Central Sanitária

**Snapshot da validação local de 12/11/2026, integrado posteriormente pelo [PR #290](https://github.com/maresdeandrade/RebanhoSync/pull/290) em `e6153e0c`.** A `amostra 1.pdf` é uma impressão de interface com rótulos V01/triagem B19, mas não comprova Evento factual nem os valores efetivamente registrados/usados de produto, dose ou horário de execução; nenhum fato ausente foi inferido. O patch UX restringe seleção individual/coletiva às avaliações elegíveis, fecha o diálogo somente após sucesso integral confirmado e mantém o contexto no resultado de falha, além de aplicar filtros de identidade às pendências documentais e mostrar data/hora local dos Eventos. Quatro suítes focadas passaram (45/45); após extrair o classificador de resultado para módulo puro, as duas suítes diretamente afetadas passaram novamente (23/23). O walkthrough da página real em Chromium passou: grupo misto/prévia e confirmação manual sintética, fechamento após sucesso integral, retenção do modal/Agenda/horário em falha terminal sem retry, filtros documentais e data/hora local de Evento; em 390×844 não houve overflow horizontal. Os callbacks de escrita e leituras foram substituídos por fixtures sintéticas em memória; não houve persistência, Evento real ou tráfego externo (0 tentativas, 0 erros de console). `tsc --noEmit`, ESLint (sem erros nem warnings), `git diff --check` e `gates:docs` passaram. A conferência de V01 continua limitada à interface impressa: produto, dose e horário factual real permanecem não comprovados. A integração não comprova rollout.

B02/A05 também está **CLOSED / INTEGRATED** pelo [PR #274](https://github.com/maresdeandrade/RebanhoSync/pull/274), merge `0673a9747cf6e45bd6da4c368f4722c4572cd49d`: caller durável, transação do comando/fila e destino efetivo do desmame. As 59 provas locais já registradas conservam seus limites; sem certificação de kill real, dispositivos físicos ou convergência remota. C06 heterogêneo permanece [CLOSED / INTEGRATED #260](./SANITARIO_C06_GESTO_HETEROGENEO_20261030.md#estado-integrado--atualização-de-08112026); F24.7 completa não certificada. GATE-03, BLQ-002/003 e rollout mantêm os critérios próprios.

## F24 integrada — PR #270

O [PR #270](https://github.com/maresdeandrade/RebanhoSync/pull/270) foi integrado em `0206d64a5c8fe8d46700a4e9312862b417e13ba0`. Head validado `02d738cb94089736ac4709209c895c8516b3de87`, árvore `0fd36d4be4e68133104e6b508181843ef2c10186`, candidato `sha256:eaa4423961cc086141ca494caa574a2f80578a9e8893fc00f223c7805cc6232a`; 44 arquivos. A + A05 + correções Fallow integrados; esta consolidação documental não altera esses contratos.

| Evidência encerrada | Resultado observado e limite |
| --- | --- |
| FULL local final, Node 22 / Vitest 4.0.18 | 5.332 PASS, 92 skipped, zero falhas/erros de workers; exit 0, 432,05 s. Proteção externa contra Modern Standby adquirida/liberada; corrida de observação do teste da fila corrigida aguardando a Promise real. |
| [CI remoto do PR](https://github.com/maresdeandrade/RebanhoSync/actions/runs/42126989582) | `Required validation` success: FULL Ubuntu com 5.350 PASS, 74 skipped, 181,04 s; lint, Fallow 3.17.0, build, diff, gates documentais e checkout limpo aprovados. Descrição [aprovada](https://github.com/maresdeandrade/RebanhoSync/actions/runs/42126989537). Skips não são PASS. |
| B2 PostgreSQL 17, exclusivamente descartável | Rotas 0→74, 65→74 com fixtures V2/backup/restore e 72→74 validadas; histórico, fingerprints, fatos/recibos, RLS, replay, concorrência e recuperação observados nos respectivos recortes. Não repetir por esta atualização. Migration 14 usa exceção não transacional validada; SQL + histórico não possuem atomicidade estrita nesse arquivo. |
| Migrations A05 73/74 | `20261103180000_obito_sanitario_participant.sql` e `20261103181000_obito_agenda_cancel.sql`; [manifest de 74 versões](./evidence/F24_CONSOLIDATED_MIGRATIONS_20261104.json). Nenhuma migration histórica alterada. |

Óbito é Evento factual. A05 cancela condicionalmente a intenção comum e dispensa somente participante sanitário pendente; preserva atendimentos, demais animais, fato e recibos. Worker/pull mantêm proteção de pendências, resultado por operação e recuperação após sucesso parcial/replay; mudança de fazenda não autoriza escrever em outro contexto. Fontes: `src/lib/offline/ops.ts`, `syncWorker.ts`, `pull.ts` e `supabase/functions/sync-batch/obito-agenda.ts`.

**Código integrado ≠ schema aplicado ≠ operação habilitada.** Rollout exige **schema V3 completo → Edge compatível da mesma baseline → frontend**, com autorização própria. Em backend de 65 migrations, pull pode gerar PGRST205 mesmo com push OFF; obrigação permanece pendente. Gates OFF não resolvem essa incompatibilidade. Não se declara implantação, F24.7/F24.8, GATE-03 ou dispositivos físicos certificados.

Diagnósticos herdados: 220 TypeScript e três Deno no comparativo registrado, sem novos naquele recorte; não certificados limpos. Evidências finais externas: `C:/Users/mares/.codex/artifacts/f24-final-20261104-1ae3cd0815b9/queue-full-final-20261105/` (`outcome.json`, `full-final/tests.json`) e `pr-publication-20261105/outcome.json` no mesmo pacote pai. Handoffs anteriores e seus números permanecem snapshots; não substituem este fechamento.

### Pendências locais após F24

Auditoria dos 75 arquivos do checkout antigo: **34 integrados** (33 idênticos e um com linha vazia adicional), **36 divergentes/superados**, **três deltas funcionais exclusivos** e **dois artefatos/evidências**. Não reaplicar o conjunto. Snapshot verificável dos três deltas e de `docs/ux/UX-DISCOVERY-02.md`: `C:/Users/mares/.codex/artifacts/post-f24-preserved-1793933077154/`; manifest com hashes dos 75 arquivos e cópias dos quatro exclusivos. Checkout antigo e demais worktrees preservados; limpeza depende de autorização específica e conferência dos hashes antes de qualquer descarte.

- B02/A05: integrado pelo [PR #274](https://github.com/maresdeandrade/RebanhoSync/pull/274), merge `0673a974`; `handleJourneyMilestone` usa `registerCalfJourneyGesture`; comando por farm/Agenda e operações são persistidos na mesma transação. Replay não reconstrói payload/horário/base do movimento nem reabre rejeições. 59 testes focados locais (31 serviço, 5 UI, 9 builder, 10 movimento e 4 ACK) comprovam o recorte com transporte simulado; kill real, dispositivos físicos e convergência remota não comprovados. [Contrato](../architecture/OPERATIONAL_FLOWS.md#conclusão-d7d30desmame--b02a05). #257 e parto P0 preservados.
- B01/F07: integrado por #272; retomada restrita por revisão ausente, com IDs/rejeições preservados, sem restrição nominal por e-mail. Evidências locais/CI da entrega anterior não são seed operacional ou execução de backend real nesta tarefa.
- F02/H02/D06/C07: [UX-DISCOVERY-02 reconciliada](../ux/UX-DISCOVERY-02.md) com #265/#268/#271. Decisões de 29/10 preservadas; GATE-03 bloqueado, sem homologação UX ou ACL universal presumida. Participação irrecuperável excepcional permanece condicional.

Os fechamentos históricos abaixo continuam válidos nos respectivos escopos; itens chamados futuros em snapshots antigos não reabrem colaboração, fechamento ou continuidade já integrados por #268.

## Entregas integradas até os PRs #264 e #265 — 01/11/2026

Baseline remota confirmada: `origin/main@23893a9761b863bc08acd8414184d5d94009ae71`. Os dois PRs estão `MERGED`; os respectivos checks `Required validation` e descrição passaram nos heads abaixo. [Required validation #264](https://github.com/maresdeandrade/RebanhoSync/actions/runs/41273474095) e [#265](https://github.com/maresdeandrade/RebanhoSync/actions/runs/41331637982) aprovados nos respectivos heads. Esta reconciliação é somente documental: não repete homologações, aplica migrations ou altera autorização operacional.

| Entrega | Merge / head validado | Resultado comprovado e limite |
| --- | --- | --- |
| [Pesagem neonatal #257](https://github.com/maresdeandrade/RebanhoSync/pull/257) | `c752c9a2` (29/10/2026) | Correção integrada: salvar/reabrir ficha inicial não gera nova pesagem; peso inicial preservado e mudança exige correção factual explícita. Nova medição segue Registrar > Pesagem. A05 correspondente superada, sem reabrir replay de parto nem encerrar outras extensões. |
| [Segurança F6/C07 #258](https://github.com/maresdeandrade/RebanhoSync/pull/258) | `8e89a5bd` (29/10/2026) | Proveniência por regra, carência por finalidade/zero explícito e segurança de persistência integradas. Habilitação operacional, implantação e validação do ambiente real são independentes; merge não promove catálogo/regras automaticamente. |
| [GTA/CAS #264](https://github.com/maresdeandrade/RebanhoSync/pull/264) | `56dbe1b1` / `01c544c5` | `ACCEPTED_INTEGRATED`: registro factual com avisos documentais/sanitários, leitura de casos com projeção stale e erros técnicos preservados. Três cenários Auth/Edge/PostgreSQL/ACK/pull em stack descartável; 34 testes de composição com C06 e correções de CI cobertas por 116 e 13 testes focados, em recortes distintos. Sem resolvedor persistido CAS-02B ou autorização oficial de trânsito. |
| [Sanitário V3.1/V3.2 #265](https://github.com/maresdeandrade/RebanhoSync/pull/265) | `23893a97` / `8012dfcb` | Fundação A/B/C, contrato único 3, execução por subconjuntos, recibos, efeitos/leitores e recuperação offline. [Evidência versionada](./evidence/SANITARIO_V31_V32_LOCAL_20261101.json): 507 testes/36 arquivos, lint 44 arquivos e nenhum erro TypeScript novo no recorte comparado; provas SQL/HTTP/UI locais têm escopos próprios e não foram repetidas neste fechamento. |

V3.2: o cenário 30/15/5/5/5 confirma três Eventos, 25 atendimentos, cinco pendências e Agenda aberta. Recovery recupera somente identidade/fazenda antes validadas; cada envio subsequente revalida sessão/membership remotamente. Revogação conserva fato/operação pendentes, sem consumo remoto. As seis migrations forward-only de #265 estão integradas no Git; aplicação em ambiente existente exige autorização própria, ordem canônica e validação do alvo. Integração não comprova implantação, ativação real ou homologação PWA/cold start/kill/dispositivo.

C06 permanece `C06_TECHNICAL_CLOSED / INTEGRATED`; `F24.7_FULL_CERTIFICATION = NOT_CERTIFIED`. BLQ-002/003 e GATE-03, colaboração completa, fechamento gerencial e continuidade mantêm seus limites. As duas gestures originais GTA não foram recuperadas por esses incrementos: [pendência independente](./OPEN_REVIEW_ITEMS.md#gtacas--incidente-independente-do-encerramento-funcional). Nenhum merge comprova remoção da pasta temporária administrativa anteriormente bloqueada.

## Sanitário V2 — continuidade pós-F9 — 25/10/2026

**V3.1/V3.2 integrada — PR [#265](https://github.com/maresdeandrade/RebanhoSync/pull/265), merge `23893a97` em 01/11/2026.** Fundação, execução progressiva e recovery offline integrados; [evidências e limites](./CURRENT_PHASE_HANDOFF.md#entregas-integradas-até-os-prs-264-e-265--01112026). A homologação local não comprova implantação/ativação real, PWA totalmente desconectada, colaboração completa, fechamento gerencial ou continuidade. **BLQ-002/003 ABERTOS; GATE-03 BLOQUEADO.** As notas de autorização de 30/10 abaixo são snapshots históricos anteriores à integração.

**Snapshot histórico exclusivamente documental — 30/10/2026, anterior à execução e integração V3.1/V3.2:** [design da Agenda Sanitária V3 aprovado pelo PO](../superpowers/specs/2026-10-30-sanitario-agenda-v3-design.md), sem implementação ou certificação. A decisão de fechamento offline está resolvida; as extensões técnicas e seus aceites estão nas [pendências existentes](./OPEN_REVIEW_ITEMS.md#agenda-sanitária-v3--pendências-técnicas-do-design-aprovado), com [sequência candidata](./MASTER_BACKLOG_EXECUTION_PLAN.md#incrementos-candidatos-da-agenda-sanitária-v3). Participação não decorre de consulta; irrecuperabilidade não autoriza fechamento forçado automático. **BLQ-002/003 abertos; GATE-03 bloqueado.** Não iniciar writing-plans, Etapa 3, runtime, backend ou rollout. Este vínculo não substitui a F24.6A2 do plano ativo, não reabre P0/I01/I02/I04 nem certifica por associação os recortes V2 descritos abaixo; novas decisões de design não são nova frente executada.

**FATO CONFIRMADO:** F6–F9 pública `CLOSED / INTEGRATED` pelo PR #244 em `0e7f5137`, ancestral do baseline atual acima. Resultado, oito arquivos integrados, checks e limites no [último resultado](./LAST_PHASE_RESULT.md). Publicação histórica e integração Git são operações distintas; nenhuma nova operação de catálogo foi executada. Os relatórios F6–F9 e VF1–VF5 mantêm suas decisões históricas, sem serem reescritos como certificações atuais.

VF1–VF5 já estão integrados pelo PR #242 (`c9155a5`); os commits `4446725` e `fb68d89` são ancestrais de `main`. O [relatório VF5](./SANITARIO_V2_VF5_INTEGRACAO_20261024.md) documenta catálogo com fontes por campo, correção do contexto obsoleto de fazenda e harnesses de recuperação. O código integrado confirma `farmContextRevision` em `src/hooks/useAuth.tsx`, `TechnicalSources` em `src/pages/SanitarioCatalogoV2.tsx` e os guards de planejamento em `src/lib/sanitario/agenda/sanitaryPlanningPolicyV2.ts`.

**Avanço confirmado do PR #245:** [merge `20fd5c6f`](https://github.com/maresdeandrade/RebanhoSync/pull/245), commit `e865181`, integra `pendingFarmSelection`, `changingFarm` e bloqueio de `refreshSettings` durante seleção explícita; limpa papel anterior e encerra/invalida a transição em perda de sessão ou rejeição de ownership. `src/hooks/__tests__/useAuth.farmContext.test.tsx` cobre seleção/RequireFarm, token refresh, falha de papel/retry, expiração e ownership com dependências simuladas. Insumos também ganhou isolamento de snapshots/formulários/comandos e verificação transacional de referências por fazenda em `createGesture`. São entregas implementadas, não pendências a reimplementar. [Required validation #245](https://github.com/maresdeandrade/RebanhoSync/actions/runs/40217452023) e PR description passaram; teste/build aprovados no head `e865181` não equivalem à certificação sanitária integrada proposta abaixo.

### Fechamento técnico C06 — #259–#262 integrados

**C06_TECHNICAL_CLOSED / INTEGRATED.** Merge do [PR #262](https://github.com/maresdeandrade/RebanhoSync/pull/262) confirmado em `main@5d472d6d4684c5b45eadbc3f190462030a026d95` (30/10/2026,22:18 em São Paulo). Main remota reconfirmada; HEAD local edf8fbe tem árvore idêntica à main integrada. Fechamento exclusivamente documental, sem nova execução funcional, banco, gate operacional ou publicação.

| PR integrado | Merge | Evidência consolidada e limite |
| --- | --- | --- |
| [#259](https://github.com/maresdeandrade/RebanhoSync/pull/259) | `20a7b3b` | [C05 AuthProvider/serviços reais](./SANITARIO_C05_C06_COMPOSICAO_20261029.md):7/7; sessão, farm-switch, APPLIED/ACK/replay e recuperação no backend local isolado. |
| [#260](https://github.com/maresdeandrade/RebanhoSync/pull/260) | `8de882d` | [Gesto heterogêneo](./SANITARIO_C06_GESTO_HETEROGENEO_20261030.md):9/9; sucesso parcial por operação, lost ACK e reconciliação de planejamento. |
| [#261](https://github.com/maresdeandrade/RebanhoSync/pull/261) | `d6abd012` | [Dependências/CAS](./SANITARIO_C06_CAS_DEPENDENCIAS_20261030.md):8/8; terminalidade causal e intenção com alvo invisível conservada. |
| [#262](https://github.com/maresdeandrade/RebanhoSync/pull/262) | `5d472d6` | [Fato/estoque/recuperação](./SANITARIO_C06_FINAL_FACTUAL_ESTOQUE_20261030.md):F1–F4 originais4/4; F2/F4 pós-review2/2;33 testes focados. Reserva préACK, rejeição recorrente e snapshot paginado comprovados. |

Contagens têm recortes distintos; F2/F4 revalidam casos existentes, não são novos cenários somáveis à matriz4/4. [CI #262](https://github.com/maresdeandrade/RebanhoSync/actions/runs/41137189414):5.177 testes aprovados,74 ignorados; lint, Fallow, build e gates aprovados no commit edf8fbe. Evidências locais, hashes, identidades, recibos/saldos e cleanup permanecem nos relatórios/JSONs existentes, sem reescrita dos snapshots históricos.

**F24.7_FULL_CERTIFICATION = NOT_CERTIFIED.** Integração técnica encerrada não certifica produção. Permanecem separados: demais comandos exigidos pelo alvo de liberação, critérios PWA/kill/dispositivo, carências sem fonte comprovada na fixture, autorização operacional e rollout. Definir o gate F24.7 é o próximo passo já registrado; esta atualização não o executa nem inicia nova unidade C06. C02/F6 e demais frentes preservados.

### Atualização C05/C06 e decisão de suficiência — 30/10/2026

Baseline remota reconfirmada por fetch e ls-remote: `origin/main@d6abd01206e2c6207713c90599a4f31ec94133cb`, merge do [PR #261](https://github.com/maresdeandrade/RebanhoSync/pull/261). Worktree `c06-cas` limpa no início, branch `codex/c06-cas-dependencies`, HEAD `b6984307e0daa2029bc2c0e8f17b6ad0bc59307e`; `git diff HEAD origin/main` vazio: árvores idênticas. Não houve checkout, commit, push, merge, deploy ou acesso a banco nesta auditoria. Demais baselines do documento permanecem históricos.

**Incrementos CLOSED / INTEGRATED, sem reabertura:** C05 [#259](https://github.com/maresdeandrade/RebanhoSync/pull/259), composição AuthProvider/serviços reais, 7/7; C06 heterogêneo [#260](https://github.com/maresdeandrade/RebanhoSync/pull/260), 9/9; C06 dependências/CAS #261, 8/8. As matrizes são locais descartáveis, não certificações de produção. O patch #261 limita terminalidade a predecessor conhecido da mesma gesture/fazenda/alvo; CAS08 conserva a intenção cujo alvo é invisível em B. Relatórios [C05](./SANITARIO_C05_C06_COMPOSICAO_20261029.md), [heterogêneo](./SANITARIO_C06_GESTO_HETEROGENEO_20261030.md) e [CAS](./SANITARIO_C06_CAS_DEPENDENCIAS_20261030.md) preservam seus snapshots pré-integração.

**Decisão da auditoria anterior: `ONE_TARGETED_INCREMENT_REQUIRED` (superada pela execução C06-FINAL abaixo).** Os componentes factuais e de estoque têm cobertura atual; falta prova integrada atual da composição `primary_execution` → Evento/detalhe → movimento/saldo → ACK/replay/reconcile reais. Isso é lacuna de validação, não defeito funcional demonstrado nem autorização para reimplementar o domínio. F24.7 completa permanece `NOT_STARTED`; não há rollout ou liberação operacional.

#### Matriz de contratos × evidências × lacunas — snapshot anterior ao C06-FINAL

| Contrato e fonte de verdade / writer | Classificação e evidência aplicável | Limite residual |
| --- | --- | --- |
| Planejamento: Agenda; writer de planejamento → `create_agenda`/`reschedule_agenda` na RPC canônica | `PROVEN_CURRENT`: #259/#260/#261, 7/9/8 cenários, baselines específicas dos respectivos JSONs, integrados na main atual; zero Eventos/estoque nas matrizes de planejamento | Não generalizar para execução factual |
| Fato: Evento, detalhe e relação Evento–Animal; `executeSanitaryAgendaV2` → `apply_factual_core` / `internal_sanitario_sync_v2_apply_factual_core` | `PROVEN_CURRENT` local: 56 testes do executor na CI #261. `HISTORICAL_VALID` no servidor: VF4, HEAD 4b43fc10 + working tree com hashes, backend local sanitary-review-1e6d7817; standalone aceito/repetido conserva 1 Evento e 1 detalhe | VF4 envia envelope standalone, não compõe writer de primary_execution + estoque; não prova produto/carência específicos |
| Estoque: `insumo_movimentacoes` vinculado por `source_evento_id` e saldo; mesmo gesto factual, Edge/guard de dependência e writer existente de estoque | `PROVEN_CURRENT` nos componentes: executor, 8 testes cutover, 6 da dependência e worker. `GAP` na composição real atual; Fase 12 registra certificação remota, mas não basta a declaração sem execução/recibo rastreável aplicável a esta composição | Nenhuma matriz VF4/#259–261 demonstra consumo positivo: VF4 termina com estoque 0; #260/#261 com Evento/estoque 0 |
| Carência: snapshots congelados do fato/produto, fonte forte vinculada à regra e cobertura withdrawal; `buildOperationalWithdrawalSnapshotV2`, projeção legada | `PROVEN_CURRENT` local: 50 testes snapshot, executor e upgrade v33→v34 na CI #261. `CONDITIONAL` para comando integrado com carência calculada | Usar apenas fonte/regra/qualificadores suficientes; caso contrário unknown. Produto documentalmente aprovado não autoriza execução; zero leite não libera carne |
| Rejeição, sucesso parcial e dependências: resultados/ledger por operação, consumidor/recovery existentes | `PROVEN_CURRENT`: #260/#261 reais para planejamento; worker 16 testes e guard de estoque 6 com respostas/dependências simuladas. `GAP` para fato/estoque em transporte real composto | Provar fato rejeitado sem baixa órfã e fato aceito com movimento falho recuperável, sem apagar o fato confirmado |
| Identidade, replay, lost ACK e reconcile: ledger canônico, fila e obrigações duráveis | `HISTORICAL_VALID`: replay factual standalone VF4. `PROVEN_CURRENT`: #259–261 no planejamento, 10 testes pull e 16 worker. `GAP` para lost ACK/replay conjunto fato + movimento | IDs/recibos, saldo e snapshot devem permanecer únicos após reload/reconnect; não inferir da prova de planejamento |
| CAS, sessão, ownership e RLS: RPC/ledger e guards AuthProvider/Edge/RLS | `PROVEN_CURRENT` no recorte #259–261 (duas fazendas reais locais); `HISTORICAL_VALID` para ACL/standalone VF4 | Não certifica todos os comandos/concorrências nem backend produtivo; incorporar asserções A/B na unidade factual, sem repetir matriz Auth/CAS |
| Compatibilidade da evidência histórica | `HISTORICAL_VALID` delimitado: hashes VF4 de Edge index.ts, sanitario-v2.ts, ownership.ts e localReadBoundary.ts iguais ao checkout atual; nenhum delta de migrations de fb68d89 até main. CI #261 tem árvore igual à main integrada | `REVALIDATION_REQUIRED` da composição cliente factual: executor mudou após VF5 (ramo neonatal/contexto e leitura da proveniência v34); pull e consumidor também mudaram. Não transpor automaticamente o resultado remoto da Fase 12 |
| Crash/restart, PWA e físico | `HISTORICAL_VALID`: VF3 fecha/reabre contexto Chromium; #260/#261 cobrem reload/IndexedDB. `CONDITIONAL`: kill abrupto, cold start sem assets e dispositivo físico; `NOT_APPLICABLE` à auditoria read-only | Escolher alvo de certificação antes desses testes; ausência não é bug presumido nem bloqueia integração já concluída |

**Provas inspecionadas:** JSONs VF4, VF5, C05, heterogêneo e CAS; código dos respectivos harnesses e testes factuais/estoque/pull/carência. A VF4 declara 1 Evento, 1 detalhe, estoque 0 e carências preenchidas 0; o harness remote-factual mantém aceitação canônica positiva BLOCKED com gates OFF, portanto não substitui a prova faltante. A convergência de 19/10 cobre planejamento e não consumo factual. Os resultados remotos históricos da Fase 12 e o stale PT409 de 05/10 mantêm seu escopo; não foram reexecutados nem reabertos.

[CI #261 / run 41076218481](https://github.com/maresdeandrade/RebanhoSync/actions/runs/41076218481), head b698430: 509 arquivos / 5.170 testes aprovados; 4 arquivos / 74 testes ignorados. Logs conferidos, com 56 executor, 50 snapshot de carência, 16 worker, 10 pull cutover, 8 cutover, 6 dependência estoque e 1 upgrade. São testes locais/de componentes (transporte simulado onde indicado), não 147 cenários E2E. Não houve nova suíte funcional nesta auditoria; a identidade de árvore permite reutilizar essa CI. TypeScript: comparação CAS 232→232 sem novos; 38 do e2e na VF5 são outro escopo histórico. Não se declara typecheck global limpo.

#### Plano da única unidade adicional — executado no C06-FINAL abaixo

Reutilizar o backend descartável/harness e writers existentes. Sem refatoração ou alteração funcional salvo defeito reproduzido. Quatro casos integrados mínimos, compartilhando fixtures sintéticas A/B:

1. Executar Agenda pelo writer canônico com produto, insumo/lote, quantidade/unidade e confirmação explícitos: comprovar primary_execution, um Evento/detalhe/relações, movimento vinculado e saldo decrementado uma vez; APPLIED/ACK antes de DONE e pull em cliente independente. Em B, nenhuma leitura/escrita/ACK indevida.
2. Perder ACK após commit real do fato e movimento, reabrir o cliente preservando IndexedDB e repetir as mesmas identidades: recibos, Evento, movimento, saldo e snapshots invariantes, sem duplicação. Exercitar reconcile/reconnect no mesmo caso.
3. Rejeição real do fato: nenhum fato/movimento/recibo de sucesso órfão no servidor ou baixa; intenção e histórico local recuperáveis pelo contrato vigente, sem forçar status ou descartar payload.
4. Sucesso parcial real: fato APPLIED e movimento com falha controlada; preservar fato/recibo aceitos e recuperar só o pendente com identidade original. Verificar saldo único e ausência de repetição do fato.

Carência calculada entra nessa mesma matriz somente com fixture de fonte técnica/regra/produto suficientemente comprovada, cobertura e vínculo válidos, sem ativar regras reais; caso contrário afirmar unknown e registrar a condição, sem criar curadoria paralela. Snapshot histórico não muda após catálogo. Critério de aceite: evidência antes/depois, IDs/recibos, estados da fila/obrigações, saldo, isolamento e cleanup próprios; testes proporcionais apenas sobre defeito novo. Não repetir C05, heterogêneo ou CAS integralmente.

**Gates restantes F24.7:** fechar essa composição factual; delimitar/certificar os demais comandos/RPCs e combinações requeridos pelo alvo (a recertificação stale não é universal); definir exigência de cold start/kill/dispositivos e sessão sem cache antes de validá-los. F24.8 continua dependente dos pré-requisitos e autorização humana de canary/rollback/release. Esta decisão não substitui F24.6A2, não reabre C02/F6 nem ativa produto, dose, carência ou automação.

### C06-FINAL — resultado local de 30/10/2026

**C06_TECHNICAL_CLOSED / INTEGRATED** pelo PR #262, merge main@5d472d6. A [evidência factual/estoque consolidada](./SANITARIO_C06_FINAL_FACTUAL_ESTOQUE_20261030.md) fecha a lacuna da auditoria anterior: F1–F4 reais **4/4**, incluindo consumo100→98, pull em IndexedDB independente, lost ACK/replay sem duplicação, rejeição factual sem baixa e fato confirmado com movimento terminal recuperado por retry explícito da mesma identidade. Final remoto: 3 Eventos/detalhes/movimentos e 7 recibos sanitários; dois envelopes REJECTED de F3 preservados, obrigações0.

F4 reproduziu defeito no consumidor: envelope terminal do movimento apagado, projeção não confirmada retida. Patch mínimo no worker mantém rejeição recuperável, retira apenas essa projeção no ACK atômico e reconcilia lotes/movimentos com reservas locais preservadas, inclusive coalescência e ACK concorrente. RED observado; **21/21** worker GREEN e revisão independente sem finding remanescente. TypeScript232→232 sem novos; lint/sintaxe/diff/gates proporcionais aprovados. Fallow exit0 com três duplicações de fixture advertidas, sem novos achados de complexidade/código morto. Dez projetos próprios limpos; sem banco remoto, commit, push, merge ou deploy.

Fonte técnica de carência ausente na fixture: carne/leite e términos null, sem autorização inferida. Leitura concorrente pode subestimar temporariamente saldo, sem disponibilizar saldo excessivo. Revisão e integração deste incremento concluídas pelo #262; **não abrir nova unidade C06 automaticamente**. F24.7 completa, alvo PWA/kill/dispositivos e F24.8 permanecem nos seus critérios próprios. #259/#260/#261/#262 estão CLOSED / INTEGRATED; C02/F6 e demais trilhas preservados.

**Revisão para PR C06-FINAL:** transporte seletivo para main d6abd012, branch codex/c06-final-factual-recovery. Dois findings resolvidos: reserva atômica do retry stock-only/recorrência e paginação completa do snapshot de estoque. **33 focados + F2/F4 reais2/2 pós-review**; F1/F3 originais reutilizados. Escopo13 arquivos, três de runtime; origem preservada. [Resultado e identidades atuais](./SANITARIO_C06_FINAL_FACTUAL_ESTOQUE_20261030.md#revisão-independente-e-preparação-seletiva-do-pr--30102026). Fallow exit0 com quatro avisos de duplicação de fixture. Merge #262 confirmado: C06_TECHNICAL_CLOSED / INTEGRATED; F24.7_FULL_CERTIFICATION = NOT_CERTIFIED. Sem nova unidade C06.

## F24.6A1-H — registro histórico da preparação (13/10/2026; superado pela integração)

Na execução H, o pacote exclusivamente documental foi preparado na worktree
`f24-6a1-h-rebaseline/GestaoAgro`, com HEAD detached
`cd1855dba81f06c4b49ce29621af5cc20573cae9`. A branch anterior
`codex/f24-6a0-benchmark` permanece em `694f4921`; a main local ainda está em
`f4c90e89a94b4a1b27032411c678569579b13dd1` e não foi movida. Nenhum reset/rebase,
commit ou operação remota de escrita em H. PR #196 e o avanço #197 foram inspecionados.

H1 consolida somente os cinco documentos canônicos na branch
`codex/f24-6a1-h-doc-closeout`, criada sobre esse baseline, para commit local e
publicação documental independente posterior. Sem alteração funcional ou de harness;
F24.6 ACTIVE e reconnect 1k NOT_CERTIFIED. E1/E2 e artifacts históricos preservados.

### Plano histórico já executado — reconnect 1k, série independente

- Preflight novo: fetch, SHA da main, diff/hashes de fontes e harness, versões de
  Node/pnpm/Chromium/CLI/backend, portas/volumes e inventário Docker. Congelar o
  SHA escolhido durante toda a série; avanço posterior não altera a amostra em curso.
- Precondição de harness: `performance-contract.mjs` ainda fixa `BASELINE_SHA=3b3bc96d`
  e `performance-baseline.mjs` rejeita delta de produto com `BENCHMARK_REBASELINE_REQUIRED`.
  A próxima etapa precisa autorizar uma adaptação somente do harness para selecionar
  explicitamente uma baseline integrada, com novo manifest/identificador e hashes.
  Preservar a baseline histórica e seus manifests; não desativar os guards nem
  sobrescrever resultados E1/E2. O provisionador `--p0-reconnect` também inclui 10k:
  parametrizar a série limitada em vez de invocá-lo indiscriminadamente.
- Reutilizar provisionador isolado certificado; certificar novamente 60 migrations,
  schema/RLS/Auth/PostgREST/Edge e probes pequenos. Um projeto/portas/volumes próprios,
  estáveis durante a série; fixtures novas e contextos novos por run; backend
  compartilhado inalterado. Smoke de 10 gestos antes da medição, sem agrupá-lo nas amostras.
- Workload otimizado integrado: 1000 gestos UPDATE observacoes, uma operação por gesto,
  1000 animais, duas fazendas (500/500), agenda vazia, warm. Cinco runs sequenciais:
  o primeiro é o gate de progressão, seguido dos quatro restantes somente se íntegro.
  Mesma instrumentação sanitizada em todos; sem variante original, A/B ou 10k automático.
- Orçamento proposto, conservando limites diagnósticos existentes: 240s por workload,
  300s por child, 4000 requests, 600MiB recebidos e heap aproximado de 512MiB por run.
  Janela operacional máxima proposta de 45min incluindo provisionamento/seed/cleanup;
  não é SLO de produto. Registrar separadamente CPU/heap/custos da instrumentação e
  seed. Exigir capacidade livre e ausência de outro benchmark/build/teste pesado no host;
  se o harness não aplicar qualquer limite declarado, resolver antes de iniciar.
- Cada run: 1000 ACKs instalados e estados terminais esperados; EXPECTED=ACTUAL nas duas
  fazendas, backlog=0, obrigações=0, convergência, isolamento e cleanup de fixtures/IDB
  verificados. Registrar receipts, etapas, requests/pulls, bytes/linhas, instalação,
  erros/retries/timeouts e tempo monotônico; ACK observado não é latência física.
- Interromper a série no primeiro erro de seed, execução, ACK, integridade, isolamento,
  convergência, cleanup, guard excedido ou disputa de recursos. Preservar a primeira
  amostra/artefato e seu diagnóstico; nenhum retry de run para completar cinco sucessos.
  Cleanup apenas de recursos próprios, com inventário final. Publicar resultados
  individuais, mediana/min/max/MAD se houver cinco amostras válidas; sem p95/p99.

### F24.6A2 e trabalho independente

Não foi encontrada definição canônica específica de F24.6A2 no plano/roadmap atuais.
Pode avançar como proposta de inventário estático de startup, histórico/UI, bundle e
callers/queries/índices já existentes, dentro das áreas previstas para F24.6, sem
certificar escala nem criar otimização. Isso não depende do reconnect 1k e não disputa
Docker, browser ou carga de benchmark. Escopo/critério de aceite de A2 precisa ser
formalizado antes da execução. Builds, perfis CPU/memória, EXPLAIN ANALYZE, carga de
banco e testes pesados devem ocupar outra janela; usar worktree própria e não editar
o harness/fontes congelados para a série de reconnect.

## F24.6A — estado integrado e evidências anteriores

**F24.6A1 — certificação concluída / fechamento administrativo (13/10/2026):** `RECONNECT_1K = CERTIFIED` em `main@869f006679827f3baddb0afed3c3cbf22e976fa5`: smoke aprovado, 5/5 runs sequenciais de 1.000 gestos, 1.000 animais, duas fazendas 500/500, warm, agenda vazia; mediana 146,46s. ACKs, fila/obrigações zeradas, isolamento, convergência, revisão única e cleanup comprovados no [relatório único](./F24_6A1_RECONNECT_1K_CERTIFICATION.md), com evidências versionadas e hashes auditáveis. Baseline E1/E2 e falhas anteriores preservadas; sem repetição do benchmark nesta publicação.

Fechamento integrado pelo PR #200 (`99a421713abb0401f58bb9f8edfad38b5777758c`): F24.6A1 está CLOSED / INTEGRATED somente no envelope reconnect 1k certificado. O benchmark foi medido na baseline `main@869f006679827f3baddb0afed3c3cbf22e976fa5`; ver o [relatório](./F24_6A1_RECONNECT_1K_CERTIFICATION.md) para riscos residuais e limites. Não declarar capacidade geral de escala.

F24.6 continua ACTIVE. F24.6A2 é uma proposta de inventário estático independente do reconnect 1k; formalizar escopo e critérios de aceite antes de iniciar. Nenhum benchmark adicional ou otimização é autorizado por inferência.

**F24.6A1-H — snapshot histórico substituído (12/10/2026):** PR [#196](https://github.com/maresdeandrade/RebanhoSync/pull/196) `MERGED` em `6cf239fddf6a33249dbba8ce99de180e1772280e`, head integrado `694f4921d96b4acc7c07eb347d68c2d69e98c6ed`. Patch C+D, remediações Fallow G1/G2 e compatibilidade Vitest G5/G6 integrados. CI incremental [38162109877](https://github.com/maresdeandrade/RebanhoSync/actions/runs/38162109877) e gate completo [38162234927](https://github.com/maresdeandrade/RebanhoSync/actions/runs/38162234927) aprovados; gate completo com build, cleanup, 431 arquivos/3644 testes aprovados e 3 arquivos/59 testes skipped. Os quatro testes de performance executaram seus dez casos. F24.6 permanece ACTIVE; `RECONNECT_1K = NOT_CERTIFIED`, ganho geral de latência/memória NOT_PROVEN.

Baseline operacional observado: `origin/main@cd1855dba81f06c4b49ce29621af5cc20573cae9`. O avanço após #196 é o PR #197 (`605cec2`), restrito a UI de reprodução/parentesco e tsconfig; não altera C+D, testes pós-ACK ou harness. Baseline histórica E1/E2 continua `3b3bc96db331c2917167cf8370024332f505d9f7`; séries, parâmetros, hashes e relatórios históricos preservados. Próxima execução: preparar o harness para adoção explícita do baseline integrado e retomar reconnect 1k conforme o plano no handoff; nenhum benchmark executado em H.

**F24.6A1-E2 — snapshot histórico anterior à integração (SUPERSEDED):** [Seed e comparação A/B](./F24_6A1E2_SEED_DIAGNOSIS_AND_AB_COMPLETION.md) = `READY_FOR_REVIEW`. Série independente do patch final: 5/5 originais e 5/5 otimizados, 100 gestos/duas fazendas, todos íntegros. Medianas: 4.550.194→287.621 bytes, 5200→300 linhas, 16.825,40→16.097,00ms; requests/pulls preservados e intervalos de latência sobrepostos. Instrumentação somente no harness, fontes funcionais e 93 arquivos anteriores preservados. Causa do seed antigo LIMIT_NOT_PROVEN; perda de diagnóstico do wrapper corrigida e prova artificial de captura aprovada, sem atribuir quota real. Probes pequenos e sete checks funcionais PASS; ambiente próprio removido, compartilhado inalterado. Reconnect 1k NÃO CERTIFICADO; sem otimização adicional ou integração autorizada. Checagem final: origin/main avançou para 35df487c2b21b3e98fc27fdd255cf82b80748140 (PRs #193/#194, somente layout Registrar); HEAD e benchmark preservam baseline fixa 3b3bc96d, sem impacto nos módulos exercitados.

**F24.6A1-E1 — snapshot anterior:** [Implementação restrita pós-ACK](./F24_6A1E1_POST_ACK_REFRESH_IMPLEMENTATION.md) = `PARTIAL / BLOCKED_WITH_REASON`. Dois módulos funcionais alterados; 148 testes focados e sete checks com dois clientes reais PASS, inclusive reabertura após fechamento durante o pull. Patch final: 1/5 runs originais e 2/5 otimizados de 100 gestos completos; original 2 falhou durante seed com BROWSER_OPERATION_FAILURE, antes do workload, sem causa capturada. Não substituído por retry. 5200→300 linhas e ~4.55MB→0.288MB nas amostras completas, requests/pulls preservados; sem ganho geral de latência declarado. Cinco amostras por variante ainda não comprovadas; 1k/10k não executados. Três ambientes locais próprios removidos, compartilhado/artifacts antigos preservados. Pendente diagnóstico sanitizado do seed e comparação final completa. Histórico de abertura/caracterização abaixo não substitui essa decisão.

F24.6A0-B: `F24_6A0_BACKEND = READY_FOR_P0_BENCHMARKS`. [Backend local isolado certificado](./F24_6A0B_ISOLATED_LOCAL_BACKEND_CERTIFICATION.md) com 60 migrations, schema/RLS/Auth/PostgREST/Edge verificados, probes pequenos de pull/reconnect aprovados e cleanup confirmado. Banco compartilhado com 54 migrations preservado. [F24.6A1](./F24_6A1_P0_LOCAL_BENCHMARK_CHARACTERIZATION.md): PARTIAL / BLOCKED_WITH_REASON. IndexedDB/fila 60/60; reconnect 100 gestos 5/5, 1k 4/5 com ACK_NOT_CONFIRMED no quinto run; 10k não executado pelo gate. Cleanup e preservação do compartilhado verificados. Não há capacidade geral declarada nem otimização autorizada. [F24.6A1-D](./F24_6A1D_ACK_AND_READ_AMPLIFICATION_DIAGNOSIS.md): diagnóstico PARTIAL; reprodução limitada parou em 240s após 836 ACKs, sem falha de ACK reproduzida; pulls inline consumiram 54.72% do prefixo e 99.8% das linhas em snapshots comparáveis eram equivalentes. Causa original LIMIT_NOT_PROVEN; sem otimização ou 10k. [F24.6A1-E0](./F24_6A1E0_POST_ACK_REFRESH_OPTIMIZATION_DESIGN.md): READY_FOR_IMPLEMENTATION somente para desenho C+D de UPDATE observacoes único, merge dirigido de animais e transação conjunta com agenda integral; nenhuma implementação nesta etapa.

Benchmark baseline: `3b3bc96db331c2917167cf8370024332f505d9f7`, `origin/main` após a PR #191. Worktree dedicado e branch `codex/f24-6a0-benchmark`; checkout anterior e worktrees concorrentes preservados. F24.5 CLOSED / INTEGRATED pelo PR #190; snapshots anteriores não reabrem fases. O [contrato do harness](./F24_6A0_BENCHMARK_REBASELINE_AND_HARNESS_CONTRACT.md) registra comandos, evidência pequena e limitações. P0 deve preservar contagens, isolamento e convergência antes de interpretar duração. Sem capacidade declarada, rollout ou stress remoto.

## F24.5A — snapshot histórico de 06/10/2026 (SUPERSEDED)

O PR #181 integrou a [F24.4F](./F24_4F_INTEGRATED_CERTIFICATION.md) em 06/10/2026,
incluindo a correção mínima de reconcile pós-ACK de animais com outra fazenda ativa.
F24.4/F24.4F estão CLOSED / INTEGRATED no escopo certificado; resíduos físicos e
transversais permanecem aceitos, sem generalização de garantias.

[F24.5A](./F24_5A_OBSERVABILITY_BASELINE.md): review documental APPROVED,
baseline estabelecido, fase READY_FOR_REVIEW e pacote READY_FOR_COMMIT, sem CLOSED.
G01/G06–G08 continuam PARTIAL_COVERAGE, G02–G05 GAP_CONFIRMED e G09/G10 NOT_PROVEN.
Nenhuma correção funcional foi executada.

[F24.5B](./F24_5B_STRUCTURED_DIAGNOSTICS_PLAN.md) é NEXT / READY_TO_START lógico:
G02/G01 prioritários, G06/G08 secundários; G03/G04 em C e G05 em D. Preparação em
`codex/f24-5a-doc-closeout`, baseada em `origin/main@3da8c89a5dd8c2d793d8d34af749a68c9c81f59a`.
O pacote documental está local e não commitado: não há baseline integrado pós-A.
Rebaseline e escopo explícito de implementação são necessários na próxima execução.

## F24.4E — closeout integrado (histórico superseded pela transição acima)

Em 05/10/2026, o PR #178 foi integrado em `main@bc84040d17e704b30df4c5f34f9d20337d54a631`.
O guard Lote→Pasto foi corrigido por sujeito factual, sem alterar builder/CAS/RLS/`movement_v1`.
Builder 32/32, transporte 13/13, PostgreSQL isolado 58/58, baseline funcional 5/5, Deno,
lint focado e Fallow new-only passaram. [Evidência e gaps canônicos](./F24_4E_CONFLICT_RESOLUTION_CONTRACT.md#14-closeout-local-da-f244e--05102026).
`F24_4E = CLOSED`, `F24_4E_INTEGRATION = COMPLETE`; F24.4F `READY_TO_START` no mesmo baseline.
G2 deferido no backlog F24.4; G6/F24.5 e G7/F24.4F preservados. Stale sanitário fechado,
certificação completa/F24.7 e rollout não autorizados preservados. Este rebaseline
documental não inicia F24.4F nem executa deploy ou migration remota.

**HISTORICAL_CORRECT / SUPERSEDED:** a abertura e integração E1/E2 abaixo preservam
seus baselines/resultados. E IN_PROGRESS e Sanitário timeout aberto não são status atuais.

A [matriz F24.4E](./F24_4E_CONFLICT_RESOLUTION_CONTRACT.md) consolida o tratamento de conflitos por domínio sem autorizar resolução genérica. O baseline remoto foi revalidado em `main@4bfae54612be67ef5bb2502e4d79862c3517baf9`; os 12 commits posteriores ao PR #170 estão limitados à trilha de publisher/certificação Sanitário v2 e não alteram `src/lib/offline`, `sync-batch`, migrations/RLS ou os contratos da F24.4.

A characterization confirma `RECONCILE_THEN_NEW_INTENT` para stale state, `RETRY_SAME_IDENTITY` para replay persistido e `PRESERVE_BOTH` para Eventos factuais distintos. Não existe autorização para field-level merge.

`F24.4E1 — ANIMAIS_DELETE_TOMBSTONE_CAS = INTEGRATED` pelo PR #173 em `main@040c3c0605ff4f6ecabeedec1b28c5017455f6ac`. O DELETE de `animais` agora captura/persiste/transporta `expected_revision`, executa CAS atômico por PK + fazenda + revision e preserva replay antes do CAS. `UPDATE→DELETE` stale e `DELETE→UPDATE` stale foram comprovados em PostgreSQL e no E2E Auth → Edge → RLS → PostgreSQL. Workflow `36869086650`: 417/417 arquivos, 3401/3401 testes, lint, Fallow, build, docs gates, diff integrity e repository-clean PASS. Schema, migration e RLS permaneceram inalterados.

Gaps prioritários restantes: política de revisão dos demais `state_*`, convergência Evento→estado em conflitos parciais fora da vertical Animal→Lote certificada e duplicidade humana ad hoc. O Sanitário v2 continua com conflito de revisão produzido no PostgreSQL, porém transporte E2E bloqueado por timeout; essa limitação permanece explícita. A [F24.4E2](./F24_4E2_MOVEMENT_EVENT_STATE_CONVERGENCE.md) foi recertificada em 03/10/2026 após remediação B1/M1/M2/M3 sobre `400d7f17f9cf730fcd7bd841b28f590286906823`; a entrega foi integrada pelo PR #175 (`MERGED`) em 04/10/2026, no baseline atual `main@1456de00a8b19f555e99a3541394ec5cc97db797`: `F24_4E2_ANIMAL_TO_LOTE = CLOSED / INTEGRATED` e `F24_4E_G3_ANIMAL_TO_LOTE = RESOLVED`. A seção 18 preserva a recertificação e o snapshot pré-PR; o cabeçalho registra a integração atual. O fechamento anterior invalidado pelo review adversarial permanece histórico. As evidências técnicas abaixo pertencem à recertificação anterior. Inserts genéricos Animal→Lote são bloqueados na Edge e no banco; respostas separam identidade de transporte e receipt imutável; RECONCILE permanece protegido; replace é restrito à fazenda; conclusão exige snapshot de identidade/geração e instalação atômica dos resultados observados. Probes R1/R2/R3/R5/R6 passaram, com testes permanentes. Evidência: 122 testes em 13 arquivos, 57 PostgreSQL, 13 transporte autenticado, 12 digest, 12 BrowserContext nativos (E1–E10 e novo R2), baseline funcional 5/5, lint focado, Deno check e build. Typecheck app: 248 diagnósticos no baseline e no patch; zero novos. G3 está resolvido somente para Animal→Lote. Review, PR e merge/rebaseline desta entrega foram concluídos pelo PR #175; sem nova subfase ou início automático de outro item F24.4E. `REMOTE_DATA_CHANGED = NO`.

## F24.4D — closeout

A [matriz F24.4D](./F24_4D_CROSS_DEVICE_CLOCK_AUTHORITY.md) encerra a caracterização de
cross-device offline/reconnect e autoridade de relógio na branch
`feat/f24-4d-cross-device-clock-authority` (commit final `faddf64`, status `BRANCH_ONLY`).

O ciclo certificou os critical sync paths com Playwright multi-context:
- **D1**: isolamento de IndexedDB e filas entre BrowserContexts independentes;
- **D2/D3**: concorrência same-revision e simetria estrita de reconexão no CAS de `animais`;
- **D2A**: gap de transporte corrigido (`expected_revision` incluída no envelope de sync);
- **D4**: lost ACK com replay idempotente sem reexecução nem novo avanço de revisão;
- **D5**: reconexão alternada, conflito stale terminal, reconciliação, nova intenção e convergência final;
- **D6**: farm switch preservando pending, multi-tenant e revisão esperada;
- **D7**: autoridade do CAS no servidor (`STATE_WINNER_AUTHORITY = SERVER_REVISION_CAS`); timestamps do cliente não afetam o vencedor de estado;
- **D8**: clock skew local afeta elegibilidade de retry sem estagnação permanente, sem reabrir conflitos e sem duplicar operações após normalização do relógio.

Limitações preservadas:
- `REAL_PHYSICAL_MULTI_DEVICE = NOT_PROVEN`;
- `NON_ACTIVE_FARM_RECONCILIATION = NOT_TESTED`;
- `ALL_DOMAIN_CLOCK_BEHAVIOR = NOT_PROVEN`;
- `CLOCK_SKEW_CAN_BREAK_CAUSAL_DEPENDENCY = NOT_TESTED`;
- `CLOCK_SKEW_CAN_CAUSE_UNBOUNDED_RETRY = NOT_OBSERVED`.

Próxima fase: **F24.4E — Conflict Resolution Contract**.

## F24.4C — closeout

A [matriz F24.4C](./F24_4C_STATE_CONFLICT_POLICY.md) implementa controle otimista de
concorrência para `UPDATE` de `animais`: revision server-authoritative, `expected_revision`
persistida com a operação, CAS por PK + `fazenda_id` + revision e conflito terminal
`STATE_REVISION_CONFLICT`. Replay da mesma identidade continua seguro; cliente legado sem
revision falha de modo fechado.

A bateria relacionada passou 134/134, PostgreSQL real passou 3/3 e o E2E local
Auth → Edge → RLS → PostgreSQL passou 2/2. Lint, Fallow new-only, build e baseline funcional
Supabase passaram. Nenhuma migration foi aplicada remotamente. O escopo certificado é
`ANIMAIS_ONLY`; delete/tombstone completo permanece deferido; política genérica de state não generalizada.
O PR #169 foi integrado em `3b7ac50ed878d8d8d4b88874ad98c9d98816149b`; F24.4C fechada em
2026-09-27. A F24.4D tratou subsequentemente a autoridade de relógio e reconexão cross-device.

## F24.4B — handoff de fechamento

A [matriz F24.4B](./F24_4B_CONCURRENT_EVENT_WRITES.md) separou replay técnico de identidade
causal por domínio. A mesma identidade persistida não duplica; `source_task_id`,
`domain_op_id` e `operation_id` protegem causas explicitamente modeladas; conteúdo igual com
causas distintas permanece preservado. Fatos ad hoc cross-device continuam ambíguos e não
receberam heurística de deduplicação.

F24.4B encerrou sem mudança de runtime, schema, migration, RPC, RLS ou ambiente remoto.
Naquele fechamento, `REAL_POSTGRES_CONCURRENCY` e `REAL_MULTI_DEVICE` permaneciam
`NOT_PROVEN`; a F24.4C tratou depois o CAS de `animais`, sem certificar device físico real.

## F24.4A — handoff da characterization

A [matriz F24.4A](./F24_4A_CONFLICT_INVENTORY_CHARACTERIZATION.md) inventariou writers,
identidades, fila/ACK/reconcile, proteções de banco, timestamps e as classes A–I de conflito.
Replay da mesma identidade, isolamento por fazenda e ownership permanecem protegidos. Foram
confirmados gaps P1 de stale write genérico, projeção fora de ordem, delete/update e relógio
cliente influenciando read models. Não houve patch de runtime, schema ou ambiente remoto.

F24.4A foi integrada pelo PR #166. F24.4E–F24.4F não foram iniciadas, e
`REAL_PHYSICAL_MULTI_DEVICE` permanece `NOT_PROVEN`.

## F24.3 — handoff de fechamento

O [closeout F24.3](./F24_3_CLOSEOUT_AND_NEXT_PHASE_PLAN.md) consolida os PRs #157, #159,
#160, #161 e #162. Estão fechados: farm-aware replace, reconciliação de fazenda não ativa,
decisão de ownership legado `UNKNOWN`, reset explícito, retry genérico/HTTP 429/reconnect e
certificação lógica de restart com fila heterogênea multi-farm.

`REAL_PROCESS_KILL = NOT_PROVEN`: a reabertura Dexie no mesmo processo foi certificada, mas
kill/restart real com o mesmo perfil persistente não foi executado. Essa dívida não reabre a
F24.3.

## F24.2 — handoff de fechamento

O PR #151 encerrou F24.2A–F24.2E em
`main@41ffd254251bdcbf7ce440da9431ada2dfeaf993`. O closeout autoritativo e o rebaseline de
F24.3–F24.8 estão em
[F24_2_CLOSEOUT_AND_REBASELINE.md](./F24_2_CLOSEOUT_AND_REBASELINE.md).

Documentos: [auditoria B0](./F24_2B0_EVENT_PROVENANCE_STABLE_IDENTITY_AUDIT.md),
[caracterização B1](./F24_2B1_EVENT_IDENTITY_CHARACTERIZATION.md),
[failure matrix](./F24_2A_FAILURE_MATRIX.md) e [ordem de patches](./F24_2A_RECOMMENDED_PATCH_ORDER.md).

Identidade causal/replay, claim/ACK atômicos, recovery de fila e sessão, reconciliação
pós-ACK e ownership local fail-closed não retornaram ao backlog como implementação nova. A
F24.3 tratou posteriormente as jornadas prolongadas e gaps residuais registrados naquele
closeout.

## F24.0 — baseline e handoff

Premissa autoritativa atual: `zqloazqzhwauamcejmuz` é
`REMOTE_DEVELOPMENT_INTEGRATION / DISPOSABLE_INTEGRATION`, com reset permitido. O canal
Vercel `Production` não comprova produção operacional; `PRODUCTION_BACKEND = NOT_PROVISIONED`,
`PRODUCTION_DATA = NONE` e `ENVIRONMENT_ISOLATION = NOT_REQUIRED_PRE_PRODUCTION`. A criação
de segundo staging F24.1C foi deferida. A
[F24.1D](./F24_1D_REMOTE_ACL_REHEARSAL.md) comprovou 51 migrations e convergência das seis
superfícies e o E2E de `sync-batch`. A F24.1D.1 corrigiu a autorização HTTP do
`sanitario-reconcile` e comprovou matriz negativa, execução `service_role`, E2E 1/1, replay
e limpeza. F24.1 e F24.2 estão fechadas; a F24.3 foi posteriormente encerrada.

### Registro histórico anterior ao rebaseline

Os fatos de handoff abaixo foram registrados sob a premissa ambiental anterior. As evidências
continuam úteis, mas as conclusões de produção compartilhada e staging obrigatório estão
superadas pelo bloco acima.

A matriz repo × staging × produção, os release blockers e o backlog F24.1–F24.8 estão em
[F24_RELEASE_READINESS_BASELINE.md](./F24_RELEASE_READINESS_BASELINE.md).

Fatos de handoff:

- HEAD e `origin/main` foram confirmados em `93c3d1dd8401488139454c69c2a6595ae46abaa5`;
- 49 migrations canônicas estão presentes no backend compartilhado, acompanhado de duas
  versões remotas adicionais de reparo;
- baseline funcional Supabase e gate de 35 funções `SECURITY DEFINER` passaram localmente;
- long offline, RLS final, performance e delta produtivo não foram certificados;
- naquele baseline, `SANITARIO_V2_E2E_PLATFORM_BLOCKED` estava aberto; status posterior:
  `CLOSED` em 05/10/2026. Flag `false`, gate remoto `OFF` e rollout não autorizado permanecem;
- a F24.1/F24.1A.1 corrigiu o contrato `sanitario-reconcile → recompute`, convergiu os
  rehearsals A/B e passou no fluxo Edge local com `service_role`;
- staging e produção apontam para `zqloazqzhwauamcejmuz`; o backend compartilhado bloqueia
  isolamento e promoção remota; F24.2 não foi iniciada.

O detalhamento está em
[F24_1_PRODUCTION_MIGRATION_DELTA.md](./F24_1_PRODUCTION_MIGRATION_DELTA.md).

O inventário de ambientes e o plano de isolamento estão em
[F24_1B_ENVIRONMENT_ISOLATION_TOPOLOGY.md](./F24_1B_ENVIRONMENT_ISOLATION_TOPOLOGY.md).
Não há staging isolado disponível; um novo projeto Supabase dedicado em `sa-east-1`, PG 17,
é a topologia recomendada e depende de autorização explícita. A baseline reconstruível é
`PARTIAL`, o plano de rehearsal ACL é `READY`, nenhuma escrita remota foi realizada e F24.2
permanece `NOT_STARTED`.

O contrato executável de reconstrução está em
[F24_1C_STAGING_PROVISIONING_CONTRACT.md](./F24_1C_STAGING_PROVISIONING_CONTRACT.md). Ele
fixa a baseline pré-F24.1, os contratos de Auth, `APP_ORIGIN` e `avatars`, e os blobs Edge.
Nenhum projeto foi criado. `sanitario-reconcile` deve permanecer sem deploy na C.1 e só entra
na F24.1D depois das duas migrations ACL, evitando tanto o handler pré-F24.1 inseguro quanto
o handler candidato sem seu wrapper.

O restante deste documento preserva o histórico de F23 e das fases anteriores.

## Fase 23 — Simulação Produtiva e Comercial (CLOSED)

A Fase 23 V1 foi concluída e integrada em `main` via PR #134 (merge commit `28ee328e92b3cbaf4876cca170eb80e561facafe`, head integrado `f1beae045e95f6133b07dd60534aaa52f544b2ea`, baseline posterior `origin/main@28ee328e92b3cbaf4876cca170eb80e561facafe`).

Contratos e entregas integrados:
- **Fórmula Canônica**: `FATOS OBSERVADOS + PREMISSAS EXPLÍCITAS = CENÁRIO SIMULADO`.
- **Motor Puro de Simulação**: `src/lib/simulation/productiveCommercialSimulation.ts` (sem efeitos colaterais).
- **Peso Observado Explícito**: Seleção canônica factual via `selectLatestObservedWeight` / `observedWeightEvidence`.
- **Premissas Explícitas**: Parâmetros informados pelo usuário, sem defaults técnicos ocultos.
- **GMD Factual vs Assumido**: GMD factual histórico sugerido separadamente do GMD diário assumido para o período, com proteção contra sobrescrita acidental.
- **Base de Peso**: Diferenciação estrita entre peso vivo (`live_weight`) e peso de carcaça (`carcass_weight`).
- **Cobertura de Custos**: Qualificação explícita `COMPLETE` vs `PARTIAL`; ausência de custo não é tratada como custo zero.
- **Break-Even**: Calculado estritamente sob cobertura completa de custos (`COMPLETE`).
- **Apresentação Semântica**: Comparação puramente numérica entre Vender Agora e Manter sem recomendações ou autorizações operacionais imperativas. Card A rotulado como `SIMULADO (PESO OBSERVADO + PREMISSAS)`.
- **Ponto de Acesso**: CTA contextual no detalhe do animal direcionando para a rota dedicada `/animais/:id/simulacao`.
- **Zero Persistência**: Zero tabelas, zero stores Dexie, zero operações de fila, zero Eventos, zero Agendas, zero `state_*` novo e zero migrations.

Status naquele fechamento: `F23_V1 = CLOSED`, `TECHNICAL_CONVERGENCE = CLOSED`, `B3 = PLATFORM_BLOCKED / FAIL_CLOSED`, `F24 = NOT STARTED`.

## Fase 22 — gate de fontes fechado

O inventário completo está em [F22_SOURCE_GATE.md](./F22_SOURCE_GATE.md). A auditoria confirmou `22A_PARTIAL` e `22B_PARTIAL`; a `main` posterior integrou o PR `#108` e satisfez o source gate B4 de 22C, sem iniciar a F22C.

Para 22A, `eventos` + `eventos_pesagem` sustentam última pesagem observada, data, idade/freshness com limite explícito, coverage e conflitos. Não sustentam método/origem da medição nem autorizam tratar o último peso como atual. O GMD existente de occupancy foi classificado `NOT_CANONICAL` para a F22.

Para 22B, ledger, Eventos financeiros, Eventos comerciais e snapshots de custo sustentam caixa/valores observados e custos conhecidos com coverage e deduplicação explícitas. Operação comercial sem financeiro associado não entra no caixa; custo ausente não vira zero; saldo observado não é lucro real completo.

Para 22C, `B4 REMOTE_CONVERGENCE_VERIFIED` está integrado. O [contrato histórico](./F22C_HISTORICAL_OCCUPANCY_SOURCE_GATE.md) mantém `LOT_SOURCE = READY` e `PASTURE_SOURCE = READY`; F22C.1 implementa animal→lote, F22C.2 compõe animal→pasto e F22C.3 calcula duração apenas sobre boundaries demonstráveis. O fechamento combina esses intervalos com a evidência F22A e calcula delta/GMD somente entre a primeira e a última pesagem factual contida. Coverage de occupancy e peso, conflitos, `UNCLASSIFIED` e `NOT_AUTHORIZED` são propagados; ausência não vira zero. `state_*`, peso atual e o cálculo legado não são fallback dos consumidores migrados. UA/ha, @/ha e desempenho por área permanecem fora do contrato.

F22A.1 adiciona um selector puro e testes focados para última pesagem observada. O contrato filtra animal/fazenda, usa `occurred_at`, exige detail positivo em kg, não depende da ordem física, calcula `ageDays` com referência controlada e expõe empate temporal como conflito. Origem, método e freshness normativa permanecem indisponíveis.

F22A.2 extrai a evidência compartilhada e adiciona `selectFactualGmdInterval`. A [política F22A.2B](./F22A_GMD_INTERVAL_POLICY.md) conclui `UNIVERSAL_MIN_INTERVAL = CONTEXT_DEPENDENT`. A F22A.3 adiciona `calculateQualifiedGmd`, que consome exclusivamente o resultado factual e calcula delta/GMD somente para intervalo `READY` e positivo. Todo `CALCULATED` mantém `reliability = UNCLASSIFIED` e `operationalUse = NOT_AUTHORIZED`; conflito, insuficiência e entrada numérica inválida permanecem sem cálculo. Não houve UI, writer, migration, RPC/RLS, Dexie ou sync.

## F22A.4 — adoção e encerramento

A adoção de F22A foi concluída: a Home consome a cadeia canônica (`selectFactualGmdInterval` → `calculateQualifiedGmd`), elimina qualquer consumidor produtivo de `calculateIndividualGmd` e exibe exclusivamente "GMD observado" individual sem ranking por lote ou recomendação. `reliability = UNCLASSIFIED` e `operationalUse = NOT_AUTHORIZED` preservados.

```ini
F22A_GMD_ADOPTION_GATE = CLOSED
F22A_GMD_LEGACY_MIGRATION = COMPLETED
F22A = CLOSED
```

## F22B.1 — Economic Coverage

O contrato completo está em [F22B_ECONOMIC_COVERAGE.md](./F22B_ECONOMIC_COVERAGE.md). `selectEconomicCoverage` consome somente snapshots existentes do ledger, categorias e fatos comerciais. A saída mantém fazenda e período, usa `paid_at` como data econômica observada, classifica por categoria explícita com direção coerente e representa coverage, limitações e conflitos.

Estorno append-only reduz o bucket factual do original; não vira receita/custo oposto independente. Categoria ausente ou desconhecida permanece não classificada. Evento comercial v2 sem transação associada aparece como lacuna e não entra no caixa. Coleção vazia e bucket sem fato retornam `null`; zero exige fatos observados que produzam zero.

```ini
F22B_ECONOMIC_COVERAGE = IMPLEMENTED
F22B_OBSERVED_RESULT = IMPLEMENTED_QUALIFIED
F22B_ADOPTION_PRESENTATION_GATE = CLOSED
F22B_COMPLETE_PROFIT = BLOCKED
F22B = CLOSED
```

A F22B.2 implementa `calculateObservedEconomicResult` sobre o contrato canônico, sem reler fontes. A adoção via PR #123 preserva `profit = NOT_DEMONSTRATED` e `completeAccounting = false`. A F22C está fechada: histórico, duração e performance factual integrados.

```ini
F22C = CLOSED
F22 = CLOSED
```

## Fase 21 — V1 DONE

Baseline de entrada: `main@4e1c67fc7e0c4d5222a074980f1ae577ef2600fd`, com worktree limpa.
Baseline integrado da V1: `main@73437bd320e974092217cfd86574ce91cdfcc327`, PR `#102`.

`operational_history_review` é um selector puro e reconstruível que consome o `MetricResult<number>` já calculado para `eventos_periodo` e produz `DecisionRecommendation`. A fonte primária permanece `event_eventos`; `MetricResult` é read model derivado e a recomendação não é persistida nem reutilizada como evidência.

O selector exige `fazendaId`, cutoff, timezone, período e cobertura explícitos; ignora métricas de outras fazendas; mantém `partial`, `unknown`, `ambiguous` e `not_permitted` distintos; e não escolhe silenciosamente entre snapshots divergentes. Mesmo input e cutoff produzem a mesma saída.

A Home apenas apresenta pergunta, fonte, cobertura, cutoff, limitações e ações proibidas. O único CTA novo navega para `/relatorios`. Não há writer, Evento, Agenda, alteração factual, migration, RPC, RLS, Dexie ou sync no escopo.

Contrato operacional: **PRESERVADO**. Passaram 2.776 testes gerais, 29 integrações, 570 hotspots, lint, build, `gates:docs`, `git diff --check` e o CI remoto do PR `#102`.

## Fase 21 — V2 DONE

Entrega: `herd_flow_review`, implementada a partir de `main@7e9dbad8f3c3e7481582e7e6ef63307fc999e20d`, após merge do PR documental `#103`, e integrada pelo PR `#104` no merge commit `main@54ace078bf815c034e7bfdfce7b2bfca84afeaee`.

O gate técnico confirmou que a vertical não depende de reconstrução histórica de `eventos_movimentacao`: movimentos internos não constituem entrada ou saída de fronteira. A leitura reutiliza os `MetricResult<number>` existentes de `rebanho_entradas` e `rebanho_saidas`, cuja fonte primária permanece `event_eventos`; detalhes comerciais e reprodutivos são auxiliares. Nenhum `state_*` substitui histórico factual e o E2E remoto pré-F22C não é requisito desta recomendação.

O selector puro exige `fazendaId`, o mesmo período, cutoff, timezone e cobertura histórica para os dois read models. Snapshots divergentes, timezone/período incompatível, fonte ausente e escopo não declarado permanecem `ambiguous`, `unknown` ou `not_permitted`, sem vencedor arbitrário. Mesma entrada e cutoff produzem a mesma saída e as entradas não são mutadas.

A Home carrega por `fazenda_id` os detalhes comercial e reprodutivo já existentes, compõe os `MetricResult` e apresenta pergunta, fonte, cobertura, cutoff, limitações e ações proibidas. O CTA apenas navega para `/relatorios`. Foram aprovados 39 testes focados, lint, build e Fallow NEW.

A leitura não calcula saldo populacional presumido, não infere transferência externa ou descarte sem Evento, não persiste recomendação e não autoriza venda ou abate. O único efeito permitido é navegação para `/relatorios`. Writer, Evento, Agenda, `state_*`, Dexie, sync, Supabase, migration, RPC e RLS permanecem fora do escopo salvo evidência objetiva futura.

## Fase 21 — Consolidação DONE

A auditoria conjunta de `operational_history_review`, `herd_flow_review`, `weight_data_quality`, `overdue_agenda_review` e das demais `DecisionRecommendation` exibidas concluiu `F21_SUFFICIENT`: as perguntas são distintas, não há duplicação relevante e nenhuma lacuna operacional concreta justifica uma terceira vertical com as fontes atuais.

A consolidação foi apenas apresentacional. A Home mantém composição; o painel agrupa revisão operacional e cobertura/fluxo, ordena recomendações por necessidade de revisão sem persistir prioridade, explicita fontes primárias e auxiliares e permite expandir limitações adicionais. Os CTAs continuam exclusivamente navegacionais para os fluxos canônicos.

Contrato operacional: **PRESERVADO**. Recomendação continua derivação não persistida; Evento, Agenda, `state_*`, writers, Dexie, sync, Supabase, migration, RPC e RLS não foram alterados. A Fase 21 está **CLOSED** e a Fase 22 é **NEXT**, sem implementação funcional iniciada neste fechamento.

## Fechamento da Trilha B — Infraestrutura, Sync e Convergência Remota

Status: **Concluída e certificada**. Baseline de infraestrutura e sync alinhado antes da abertura da Fase 21.

1. **Auth / Grants e RLS:**
   - Migration `20260826230107_reconcile_authenticated_table_privileges.sql` versionada e alinhada.
   - Privilégios das 56 tabelas remotas autenticadas reconciliados com policies RLS.
   - Status: local = validado, staging = aplicado (42/42 migrations), produção = pendente.

2. **Admin Track (A1.1 + A2 + A2.1 + A4):**
   - Fundação SuperAdmin, RPCs de leitura segura (tokens removidos de listagem), mutação idempotente de `can_create_farm` com auditoria atômica append-only (`app_admin_audit_events`), execução autoritativa em `create_fazenda` e bloqueio imediato (42501) na revogação.
   - Script de validação `validate-superadmin-security-gate.mjs` aprovado (100%).
   - Status: staging = operacional e provisionado, SuperAdmin bootstrap = validado, produção = pendente.

3. **Fase 16 — Financeiro Gerencial (Hardening determinístico):**
   - Migration `20260601000000_financeiro_estorno_categorias.sql` recebeu hardening de `search_path` (`SET search_path = public, extensions, pg_temp;`) para compatibilidade com `pgcrypto` em schemas de extensões.
   - Limpeza de categorias órfãs classificada como `STAGING_DATA_REPAIR_ONLY`: reparo já concluído em staging e removido da migration canônica para manter o baseline estritamente reproduzível e seguro.
   - Status: staging = aplicada (42/42 migrations), produção = pendente.

4. **B4 — Convergência de Movimentação:**
   - Inclusão canônica de `eventos_movimentacao` em `STANDARD_EVENT_DETAIL_REMOTE_TABLES` em `src/lib/offline/tableMap.ts`.
   - Propagação comprovada para: `DEFAULT_REMOTE_TABLES`, `PENDING_FACTUAL_REMOTE_TABLES`, proteção de rows por `evento_id` em pull replace/merge, e pós-sync refresh.
   - Classificação de evidência: `REMOTE_CONVERGENCE_VERIFIED`; além da suíte automatizada, o round-trip real Device A → `sync-batch` → staging → Device B limpo foi comprovado em `zqloazqzhwauamcejmuz`.
   - Cenários remotos aprovados: bootstrap, segundo pull idempotente, isolamento cross-farm, reinstall, replay com as mesmas identidades, chegada detail antes do pai sem órfão permanente e coerência entre último Evento e `state_animais`.
   - F22C: fechada com fontes históricas `READY`, composição animal→pasto, duração, agregação e performance observada dentro da ocupação; consumidores compatíveis adotam coverage e ausência explícitas. Evidências: [contrato F22C](./F22C_HISTORICAL_OCCUPANCY_SOURCE_GATE.md) e [`B4_REMOTE_MOVEMENT_CONVERGENCE_20260829.md`](evidence/B4_REMOTE_MOVEMENT_CONVERGENCE_20260829.md).


5. **Sync Sanitário v2:**
   - Naquele fechamento: `SANITARIO_V2_E2E_PLATFORM_BLOCKED` aberto; status posterior `CLOSED` em 05/10/2026. Fail-closed, feature flag `false` e gate remoto desligado preservados.
   - Não bloqueia abertura da Fase 21.

6. **Ambientes:**
   - Estado histórico naquele fechamento: staging operacional e alinhado em 42 migrations. O inventário atual da F24.0 registra 49 canônicas presentes e duas versões remotas adicionais de reparo.
   - Produção: 100% inalterada.

7. **Trilha C — Hardening de Banco e Advisor (C0/C1):**
   - C0: Inventário autoritativo de 34 funções `SECURITY DEFINER` e respectivos grants catalogados sem ambiguidade (`UNKNOWN = 0`).
   - C1: Hardening de privilégios `EXECUTE` via migrations `20260827100000`, `20260827110000`, `20260827120000`. Revogação de `PUBLIC` em 100% das funções; `anon` restrito às 2 funções intencionais (`get_invite_preview`, `reject_invite`); funções de trigger e internas revogadas de `authenticated`; `get_user_emails` reforçado contra enumeração/vazamento cross-tenant; `seed_default_finance_categories` corrigido com `search_path` fixado.
   - Estado histórico no fechamento C1: staging dry-run aprovado e três migrations então pendentes. Estado posterior: C2–C7 foram concluídos, `TECHNICAL_CONVERGENCE = CLOSED`; a baseline F24.0 substitui este snapshot para decisões de release.


## Fechamento da Fase 20

Contrato operacional: **PRESERVADO**.

Writer: **NÃO ALTERADO**.

Fonte factual: **NÃO ALTERADA**.

Sync: **NÃO ALTERADO**.

Entrega concluída: **migração UX incremental de Home, Animais, AnimalDetalhe, Registrar e Agenda sobre as foundations da F18/F19**.

Evidência: patches restritos à apresentação; selectors, query state, bulk, builders, validação, submit, Evento, Agenda, `state_*`, Dexie e sync preservados; 65 testes focados aprovados; lint e build aprovados; matriz autenticada em 390×844, 768×1024, 1024×768 e 1440×900, light/dark; zero overflow estrutural; P0 do Registrar preservado; **P0 novo = 0**.

No fechamento da Fase 20, a Fase 21 estava com **marcador avançado e implementação não iniciada**; o estado corrente está registrado no início deste handoff.

## Fechamento da Fase 19

Contrato operacional: **PRESERVADO**.

Writer: **NÃO APLICÁVEL**.

Fonte factual: **NÃO ALTERADA**.

Sync: **NÃO ALTERADO**.

Entrega concluída: **foundations, branding semântico, primitives estruturais e shell/navegação responsivos**.

Evidência: tokens light/dark reais; branding separado de estado operacional; APIs existentes preservadas; navegação desktop/mobile funcional; touch targets compartilhados de pelo menos 44 px; menu Sheet e Dialog real utilizáveis; cinco jornadas carregadas em 390, 768, 1024 e 1440 px nos dois temas; P0 do Registrar preservado; **P0 novo = 0**.

Fase 20: **marcador avançado; implementação não iniciada**.

## Fechamento da Fase 18

Contrato operacional: **PRESERVADO**.

Writer: **NÃO APLICÁVEL**.

Fonte factual: **NÃO ALTERADA**.

Sync: **NÃO ALTERADO**.

Objetivo: **rebaseline visual/documental — concluído**.

Entrega concluída: **Design System alvo + `MIGRATION_PLAN`**.

Evidência visual autenticada: **Home, Animais, AnimalDetalhe, Registrar e Agenda em desktop/mobile e light/dark**. O P0 responsivo do Registrar foi corrigido e revalidado em 390, 768 e 1024 px, nos dois temas, com zero overlap/clipping, rótulos completos, 48 px, foco visível e seleção/navegação preservadas. **P0 aberto = 0**. AnimalDetalhe e as demais jornadas permanecem P1 para a F20. Agenda foi validada no estado vazio real; nenhum protocolo ou intenção futura foi fabricado para preencher a tela.

Próxima entrega esperada: **Fase 19 — foundations, shell e branding**, sem antecipar a migração das jornadas críticas reservada à F20.

Fase 19: **marcador avançado; implementação não iniciada**.

## Impacto da entrega integrada da Fase 17 no mapa operacional

Mapa canônico: [docs/architecture/OPERATIONAL_FLOWS.md](../architecture/OPERATIONAL_FLOWS.md)

Fluxos afetados: `leitura de pesagem`, `leitura de Agenda aberta`, `Home`

Contrato: `PRESERVADO`

Seções afetadas: `17`, `21`, `23`, `25`, `27` e `28` (somente consumo dos contratos existentes)

Atualização documental pendente: `NÃO`

## Entrega da Fase 17 — Decisão Assistida

A implementação introduz `DecisionRecommendation<T>` como read model puro, local e reconstruível. Não persiste recomendação e não reutiliza recomendação anterior como evidência. Mesmo snapshot + mesmo cutoff produz a mesma saída.

Decisões implementadas:

- `weight_data_quality`: usa `eventos` + `eventos_pesagem`, ambos com `PULL_PADRAO` comprovado no baseline. Evento-base sem detail nunca confirma peso. Freshness sem limite técnico configurado retorna `not_permitted`; peso stale ou convergência incompleta retorna `partial`; conflitos ficam `ambiguous`.
- `overdue_agenda_review`: usa `state_agenda_itens` com `PULL_PADRAO`. Agenda aberta prova pendência; Agenda concluída/cancelada permanece estado administrativo e não comprova Evento. Snapshot vazio só confirma zero quando a convergência declarada está verificada.

Proveniência exposta na Home: pergunta, fazenda/entidade, fontes, modo de convergência, cutoff, timezone, cobertura, campos presentes/ausentes, conflitos, status, razão, limitações e ações não autorizadas. Os únicos CTAs navegam para Pesagem ou Agenda; não há writer nem efeito factual.

Isolamento: todas as coleções são filtradas novamente por `fazendaId` dentro dos selectors puros. Registros cross-farm não entram na evidência, cobertura, status ou conflitos. O snapshot da Home já é carregado por índice de fazenda, mas essa filtragem anterior não é a única fronteira.

Limitações de convergência preservadas:

- `eventos_movimentacao`: no escopo da F17 não foi utilizado; a convergência de pull padrão foi posteriormente resolvida na Trilha B (`STANDARD_EVENT_DETAIL_REMOTE_TABLES`) com `AUTOMATED_CONVERGENCE_VERIFIED`;
- superfícies sanitárias especializadas não foram tratadas como pull genérico;

- `queue_rejections` é auxiliar técnico temporário, nunca fonte primária ou histórico;
- fallback de timezone reduz a recomendação para `partial`;
- a Home limita a apresentação a cinco recomendações de peso não confirmadas; o selector permanece reutilizável por animal.

Decisões descartadas na Fase 17: autorização comercial/abate, liberação de carência, histórico completo de movimentação (reaberto para a F22C após convergência de pull na Trilha B) e nova recomendação financeira. Os motivos originais foram, respectivamente, proibição autorizativa, risco de duplicar projeção sanitária, ausência prévia de pull do detail e ausência de necessidade de uma nova leitura concorrente.

Validação: 20 testes do selector, 2 de UI, 47 focados, 467 regressões relacionadas, 29 integrações, 570 hotspots, 5 smokes, lint global e build passaram. Não houve mudança de banco, migration, RLS, RPC, Edge Function, Dexie, sync ou rollout.

## Hardening transversal integrado — PR #96

O PR #96 integrou o ciclo corretivo da auditoria operacional sem reclassificá-lo como início formal da Fase 17. O pacote cobre isolamento cross-farm, occupancy canônico, sociedade pecuária vigente, reconciliação mixed-result por operação, retry idempotente, sucesso parcial sanitário, prevenção de double submit, acessibilidade de dialogs e normalização dos gates de importação/lint.

No caso reprodutivo que motivou o último hardening, o pacote preservou o contrato canônico de dependência, rollback e resultado por operação documentado no [mapa operacional](../architecture/OPERATIONAL_FLOWS.md).

Commits de fechamento: `7a551a325d9b631c02f43f6e5b487dde10b8e71d` (propagação terminal contextual), `3a0cd1e24ef7209b14d1045992ef904e9f973942` (cleanup Supabase rastreado) e `fcc977a9d6087ebbf76364e400bf03a9dd686bac` (exclusão de `GRAPHIFY_USAGE.md` do pacote). Merge commit: `4e208ba090daa652f2735c94403317ed4ecbf045`.

O CI final de `main` aprovou 2.668 testes em 354 arquivos, lint, build, baseline Supabase descartável, gates documentais e repository-clean. A configuração/migration Supabase contida na branch ficou apenas versionada e validada localmente; não houve deploy em staging/produção nesta integração. O rollout sanitário permanece desligado.

## Saída integrada da Fase 15

A Fase 15 implementou o contrato `MetricResult<T>` com `complete`, `partial` e `unavailable`, fontes, limitações, período e cobertura. `MetricCoverage` distingue histórico, snapshot atual e planejamento; histórico sem evidência verificada permanece conservador; zero local sem cobertura vira indisponível; e pendências locais tornam o resultado parcial.

`MetricPeriod` registra fronteiras inclusivas, campo factual e timezone. `fazendas.timezone` é usado quando válido; ausência ou valor inválido usa timezone de runtime com limitação declarada. O agregador filtra explicitamente todas as coleções por `fazendaId`.

A reprodução usa `rebuildReproductiveProjection`; a demanda futura prefere Agenda Sanitária v2; o histórico do rebanho usa Eventos factuais; e KPIs comerciais selecionam positivamente Eventos com `payload.kind = "commercial_operation_v2"`, exigem detalhe vinculado para valores e excluem simulações explícitas.

O Validate repository remoto passou integralmente antes da integração. O merge não alterou migration, RLS, schema, RPC, Edge Function, grant ou sincronização remota.

## Saída integrada da Fase 16

A Fase 16 — Financeiro Gerencial — foi integralmente validada e integrada à branch principal.

Baseline de entrada: `2f3aaa449d39c39e5841461e0450e50b0b2e981a`
Feature head: `078cfcad654b7e92b7ec94b8a2145bb9123dbc55`
PR: `#94`
Merge commit: `f20146505a04c0eab03c0685f2bdef7763bae221`

A implementação entregou:
- **Hardening offline:** Proteção de operações pendentes em `finance_transactions` e `finance_categories` durante pull `replace`/`merge`.
- **Hardening semântico:** Prevenção de conversão silenciosa de valores inválidos/ausentes para zero; `valor_total` estritamente positivo; sumários distinguindo realizado de previsto; cancelado ignorado na agregação.
- **Classificação Canônica:** `classifyCommercialOperation` e `classifyLedgerTransaction` separam fatos do ledger, isolam simulações comerciais e deduplicam vínculos, prevenindo dupla contagem (Evento × ledger × comercial).
- **Modos Temporais:** Agregação separada por caixa (realizado com `paid_at`), competência (`competence_date`), previsão (status previsto com `due_date`) e vencido.
- **Estorno Append-Only:** `reverses_transaction_id` com constraints contra *self-reference* e múltiplos estornos, preservando o lançamento original de forma imutável.
- **Categorias Determinísticas:** UUID determinístico customizado (SHA-256) com convergência cliente/Postgres. O `sync-batch` exige compatibilidade total (fazenda, slug, ID canônico, `is_default=true`) para aceitar `collision_noop`; divergências retornam `CONFLICT`.
- **KPIs Conservadores:** O *Operational Summary* passou a exigir cobertura histórica para tratar ausência de dados como zero factual; sem evidência, a métrica retorna `unavailable` com limitações explícitas declaradas.

A migration associada (`20260601000000_financeiro_estorno_categorias.sql`) foi versionada em `main`, porém **NÃO foi aplicada em staging ou produção** durante esta fase. O RLS e o isolamento por `fazenda_id` permaneceram preservados.

## Contratos preservados após a Fase 17

A Fase 17 foi integrada preservando os limites abaixo, que continuam obrigatórios na Fase 18:
- Recomendações não são fatos.
- Insights, sinais e tags são auxiliares.
- Não autorizar automaticamente venda ou abate.
- Não liberar carência automaticamente.
- Não fabricar peso atual nem aptidão operacional.
- Toda recomendação deve expor fonte, período, qualidade e limitações.
- Evento permanece a fonte histórica factual.
- `state_*` permanece read model.
- Agenda permanece intenção futura.
- O Financeiro Gerencial não equivale a contabilidade fiscal.

## Histórico — Fechamento funcional da Fase 13

- cobertura e IA podem ser iniciadas na ficha ou no painel reprodutivo; o serviço permanece Evento factual e alimenta histórico e próximo estado;
- diagnóstico positivo e negativo são registráveis pela UI; PRENHA, VAZIA e DPP vêm da reconstrução histórica;
- parto e aborto encerram a gestação exibida; parto cria vínculo mãe–cria e seis Agendas sanitárias v2, enquanto aborto não cria dependentes;
- pós-parto e cria inicial permanecem navegáveis após o parto;
- correções permanecem Eventos append-only e a leitura usa o significado factual vigente;
- o único gap encontrado estava no adaptador de taxonomia das telas: cache reprodutivo antigo podia sobreviver a um contexto canônico VAZIA ou vazio;
- o patch passou a usar `rebuildReproductiveProjection` para DPP e último parto e torna o contexto factual explicitamente carregado autoritativo sobre `taxonomy_facts`;
- não houve alteração de persistência, Dexie schema, sync, Supabase, Sanitário v2, migration, RLS ou RPC.

Validações executadas: dois smokes integrados (parto e aborto), 14 testes em 2 arquivos, ESLint dos 3 arquivos TypeScript alterados, `git diff --check` e build único. O build manteve warnings preexistentes de Browserslist, chunks e import misto do Dexie. A automação visual via `agent-browser` não foi executada porque o binário não está disponível no ambiente; acessibilidade e navegação foram inspecionadas nos componentes e rotas existentes.

## Entrega da Agenda neonatal v2

- cura de umbigo permanece classificada como Sanitário, mas não cria mais `agenda_itens` no gesto de parto;
- cada cria recebe seis intenções canônicas independentes: D0, D1 e D2, manhã e tarde;
- a intenção fica em `ops_sanitario_agenda_v2` e seu único alvo em `ops_sanitario_agenda_animais_v2`, com vínculo ao Evento de parto preservado em metadata;
- D0 usa a data programada e a janela canônica da Agenda v2; não existe `interval_days_applied = 0`;
- IDs de Agenda e `dedup_key` são determinísticos; retry do mesmo parto retorna o gesto existente sem duplicar Evento, cria, Agenda, vínculo ou fila;
- o mesmo limite transacional Dexie persiste fato, detalhe, cria, cache, Agendas v2, vínculos e fila; falha de Agenda reverte o gesto completo;
- com o push sanitário local habilitado, os envelopes existentes `sanitario_v2/create_agenda` são ordenados depois da cria; com ele desligado, o planejamento local continua existindo;
- o worker preserva resultados aplicados de parto/cria quando processa comandos sanitários canônicos no mesmo batch;
- `sync-batch`, migrations, RPC, RLS, gates e rollout permaneceram inalterados; não houve deploy.

Validações executadas: 40 testes focados em 3 arquivos, ESLint dos 7 arquivos TypeScript alterados, `git diff --check` e um build único. O build manteve apenas warnings preexistentes de Browserslist, chunks e import misto do Dexie. Próximo passo: uma única recertificação de parto, cria, seis Agendas v2, replay, pull e cleanup.

## Entrega da expansão reprodutiva

- o `sync-batch` exige Evento e detalhe de parto aplicados antes de aceitar cria e exige cria aplicada antes da Agenda neonatal;
- dependência ausente retorna `BLOCKED_DEPENDENCY`, lookup transitório retorna `RETRYABLE` e conteúdo divergente com a mesma identidade retorna `CONFLICT`;
- parto simples ou gemelar preserva `mae_id`, `pai_id`, `birth_event_id`, `fazenda_id` e identidades; replay não duplica Evento, detalhe, cria ou Agenda;
- aborto faz round-trip somente como Evento + detalhe e a projeção histórica remove gestação/DPP do episódio afetado, sem criar dependentes de parto;
- correções de diagnóstico, parto e aborto permanecem Eventos append-only com `corrige_evento_id`; original permanece imutável, cadeia linear usa o significado vigente e ramificação é conflito explícito;
- correção de parto não recria nem altera crias ou Agendas; essa limitação continua fail-closed por ausência de compensação segura;
- o pull incremental busca Eventos, detalhes, crias e Agendas por fazenda, valida o lote completo e grava/reprojeta em uma única transação Dexie;
- o pull inicial e o especializado preservam Eventos, crias e Agendas locais pendentes; colisão divergente aborta o lote sem escrita parcial;
- `taxonomy_facts` continua cache reconstruído exclusivamente do histórico; status de sync não é evidência de domínio;
- nenhuma migration, tabela, RPC ou RLS foi criada ou alterada; não houve deploy, E2E remoto ou mudança em Sanitário v2.

Validações executadas: 20 testes focados em 3 arquivos, ESLint dos 8 arquivos TypeScript alterados, `deno check supabase/functions/sync-batch/index.ts`, `git diff --check` e um build único. O build manteve apenas warnings preexistentes de Browserslist, chunks e import misto do Dexie. Próximo passo: deploy e uma fixture remota agregada somente após autorização explícita.

## Entrega da Fase 13.5

- Evento de diagnóstico e detalhe reprodutivo reutilizam a fila compartilhada e o `sync-batch`; Evento aplicado é dependência explícita do detalhe;
- base não aplicada bloqueia o detalhe antes da escrita remota, evitando detalhe órfão e erro de FK como decisão de domínio;
- replay idêntico é idempotente e conteúdo divergente com a mesma identidade retorna conflito explícito;
- o pull incremental por fazenda aplica Evento antes do detalhe, preserva fato local pendente e rejeita colisão divergente ou vínculo cross-tenant;
- reconstrução local usa somente o histórico factual para projetar PRENHA/VAZIA e atualizar `taxonomy_facts` como cache derivado;
- DPP permanece explícita ou serviço + 283 dias; nenhum status de sync participa da projeção;
- Evento, detalhe, episódio, observação e identidades atravessam o round-trip sem incluir parto, aborto, crias ou correções;
- schema, migrations, RLS e RPCs permaneceram inalterados; não houve deploy nem E2E remoto.

Validações executadas: 18 testes focados em 5 arquivos, ESLint dos 9 arquivos TypeScript alterados, `deno check` do `sync-batch`, baseline funcional Supabase local 5/5, `git diff --check` e um build de fechamento. Próximo incremento: round-trip remoto dos demais fatos reprodutivos.

## Entrega da Fase 13.4

- correções de diagnóstico, parto e aborto são novos Eventos factuais com novo detalhe e `corrige_evento_id`; nenhum fato original é atualizado ou apagado;
- a projeção pura colapsa cadeia linear para o último fato vigente e sinaliza ramificação, ciclo e elo inválido explicitamente;
- diagnóstico corrige data efetiva, resultado, episódio, DPP explícita e observação; aborto corrige data, episódio e observação;
- parto corrige somente observação, pois o contrato atual não possui compensação segura para data, episódio, quantidade ou identidade das crias;
- correção de parto não cria cria ou Agenda neonatal e preserva `mae_id`, `birth_event_id` e identidades existentes;
- `taxonomy_facts` permanece cache reconstruído do histórico, sem participar da criação ou resolução da correção;
- retry da mesma identidade retorna a transação persistida; conteúdo divergente e ramificação retornam conflito;
- Evento, detalhe, cache e fila compartilhada permanecem atômicos no gesto Dexie, com rollback integral;
- nenhuma migration, RPC, RLS, Edge Function, sincronização remota ou alteração sanitária foi realizada.

Validações executadas: 8 testes novos em `correction.test.ts`, ESLint dos três arquivos TypeScript alterados, `git diff --check` e build de fechamento. Próximo incremento: round-trip remoto reprodutivo.

## Entrega da Fase 13.3

- o tipo `aborto` existente persiste Evento base e detalhe reprodutivo, preservando data, matriz, fazenda, identidade e observação explícita;
- vínculo informado ou derivado do episódio vigente aceita somente cobertura/IA compatível da mesma matriz e fazenda;
- a projeção encerra somente o episódio afetado, remove DPP atual e deriva `lastLossDate` do Evento;
- ausência de antecedentes não bloqueia o fato e é sinalizada por `ABORTO_WITHOUT_EPISODE`;
- aborto de episódio antigo permanece histórico sem encerrar gestação posterior;
- `taxonomy_facts` é atualizado exclusivamente pelo resultado da reconstrução histórica;
- retry não duplica Evento, detalhe ou fila; conteúdo divergente é conflito explícito;
- falha intermediária reverte Evento, detalhe, cache e fila integralmente;
- nenhuma cria, Agenda neonatal, migration, RPC, RLS, Edge Function ou sincronização remota foi criada.

Validações executadas: testes focados de Reprodução, ESLint dos arquivos TypeScript alterados, `git diff --check` e um build no fechamento. Permanecem fora do escopo: correção append-only e round-trip remoto reprodutivo.

## Entrega da Fase 13.2

- o gesto existente persiste Evento de parto, detalhe, crias, cache derivado e Agenda neonatal de forma atômica;
- a projeção encerra PRENHA/SERVIDA, remove DPP atual e deriva a data do último parto do Evento;
- ausência de serviço/diagnóstico anterior não bloqueia o fato real e fica sinalizada como histórico incompleto;
- cada cria possui identidade estável, `mae_id`, `birth_event_id` e `pai_id` somente quando explicitado ou ligado a serviço factual compatível;
- mãe e episódio são validados por `fazenda_id`, animal, tipo e cronologia;
- replay da mesma identidade não duplica Evento, cria, Agenda ou fila; divergência nas crias é conflito explícito;
- falha intermediária reverte integralmente o gesto Dexie;
- nenhuma migration, RPC, RLS, Edge Function ou sincronização reprodutiva foi alterada.

Validações executadas: testes focados de Reprodução, ESLint dos arquivos TypeScript alterados, `git diff --check` e um build no fechamento. Permanecem fora do escopo: aborto/perda, correção append-only e round-trip remoto reprodutivo.

## Entrega da Fase 13.1

- fato: Evento base + detalhe `diagnostico`, com resultado canônico positivo/negativo;
- vínculo: cobertura ou IA existente, mesma matriz, mesma fazenda e data não posterior ao diagnóstico;
- projeção: função pura sobre histórico ordenado, sem leitura de UI, Dexie, Supabase ou `taxonomy_facts`;
- DPP: explícita válida ou serviço + 283 dias; o fallback diagnóstico + 150 dias foi removido;
- cache: `taxonomy_facts` reflete somente a projeção; VAZIA elimina prenhez e DPP atuais sem apagar fatos;
- persistência: Evento, detalhe, cache e fila compartilhada permanecem atômicos em Dexie;
- idempotência: mesma identidade e conteúdo retorna a transação original; divergência é conflito explícito;
- banco remoto: nenhuma migration, RPC, RLS, Edge Function ou sincronização reprodutiva foi alterada.

Validações executadas: testes focados de Reprodução, lint somente dos arquivos TypeScript alterados, `git diff --check` e um build no fechamento. Permanecem fora do escopo: parto, aborto/perda, correção append-only e round-trip remoto reprodutivo.

## Resumo executivo

A Conformidade Sanitária v2 permanece um read model derivado/somente leitura. Os incrementos 3.9, 3.13, 4, 5 e 6 estão validados localmente e passaram pelo hardening integrado da cadeia de execução factual, snapshots, correção append-only, projeção de carência, fila, pull/reconcile e estoque.

As validações locais e a certificação remota funcional estão consolidadas, incluindo histórico externo/documental, núcleo factual, estoque, correções, carência, pull/Conformidade, sucesso parcial e a recertificação de `BLOCKED_DEPENDENCY` no `sync-batch` v20.

Decisão atual: manter a Fase 12 encerrada e o rollout sanitário desligado; avançar a Fase 13 em incrementos reprodutivos locais e verticais.

## Fontes autoritativas

- plano corrente: [ACTIVE_PHASE_PLAN.md](./ACTIVE_PHASE_PLAN.md);
- decisão permanente: [ADR-0007](../technical/adrs/ADR-0007-sync-remoto-sanitario-v2-integrado.md);
- estado macro: [ROADMAP.md](../product/ROADMAP.md);
- contratos de domínio: [SANITARIO.md](../domain/SANITARIO.md) e [SOURCE_OF_TRUTH.md](../context/SOURCE_OF_TRUTH.md);
- contratos técnicos: [OFFLINE_SYNC.md](../technical/OFFLINE_SYNC.md) e [SUPABASE_RLS.md](../technical/SUPABASE_RLS.md).

Planos encerrados e evidências em `docs/review/evidence/` permanecem históricos e não substituem este handoff.

## Estado consolidado da Fase 12

1. Validação real da Conformidade Sanitária v2 — **concluída**.
2. Documentação curta do Sanitário v2 local — **concluída**.
3. Sync Remoto Sanitário v2 — **desenvolvimento técnico concluído**.

| Subitem | Estado |
|---|---|
| 3.1 Diagnóstico schema local/remoto | Concluído |
| 3.2 Migrations necessárias | Fundação concluída |
| 3.3 RLS/multi-tenant/fazenda | Concluído tecnicamente |
| 3.4 Agenda sanitária | Concluída |
| 3.5 Agenda animais | Concluída |
| 3.6 Evento sanitário | Concluído |
| 3.7 Detalhe sanitário | Concluído |
| 3.8 Histórico externo/documental | Concluído |
| 3.9 Movimento de estoque sanitário | Concluído e recertificado no staging |
| 3.10 Retry/replay/idempotência | Concluído |
| 3.11 Sucesso parcial | Concluído |
| 3.12 Conflito multi-dispositivo | Desenvolvimento concluído; rollout bloqueado pela plataforma |
| 3.13 Recalcular Conformidade após pull | Concluído |
| 4 Produto técnico e fonte por campo | Concluído |
| 5 Correção sanitária append-only | Concluído |
| 6 Carência sanitária operacional | Concluído |
| Hardening integrado local | Concluído |

A Fase 12 está tecnicamente encerrada. Naquele fechamento, a pendência externa do conflito não bloqueava as próximas fases; o blocker foi posteriormente fechado em 05/10/2026, sem autorizar rollout.

## Componentes implementados

### Fundação remota

- migration expand do Sync Sanitário v2;
- `revision` e `expected_revision`;
- `client_op_id`, `client_tx_id` e `domain_op_id`;
- vínculo Evento → Agenda Sanitária v2;
- relação append-only Evento–Animal;
- ledger de idempotência;
- gate autoritativo fail-closed;
- comandos `create_agenda`, `replace_agenda_animals`, `apply_factual_core` e `close_agenda`.

### Transporte e processamento

- `sync-batch` v20;
- typecheck Deno limpo;
- worker com resultados canônicos `APPLIED`, `RETRYABLE`, `REJECTED`, `CONFLICT` e `BLOCKED_DEPENDENCY`;
- retry/replay sem assumir `23505` genérico como sucesso;
- sucesso parcial por operação;
- fila compartilhada existente, sem `queue_ops` paralelo;
- pull/reconcile não destrutivo.

### Cutover local

- Dexie v28;
- store factual `event_eventos_animais`;
- manifesto idempotente com estados `PREPARED`, `APPLYING`, `APPLIED` e `FAILED`;
- preservação das filas de outros domínios;
- feature flag local fail-closed e mantida em `false`.

## Contratos de domínio preservados

- Agenda é intenção/tarefa futura.
- Evento é fato histórico executado.
- Closure administrativa encerra a intenção; não prova execução.
- `state_*` é estado atual/read model.
- Protocolo é regra/configuração.
- Conformidade é leitura derivada e não fonte primária.
- Agenda concluída sem Evento não comprova execução.
- Cancelamento e dispensa não criam fato sanitário.
- Execução parcial vale apenas para animais vinculados ao Evento.
- `external_declared` não comprova regra crítica.
- `external_documented` exige referência de evidência para comprovação crítica.
- Estoque depende de Evento factual.
- Carência depende de produto executado e fonte técnica explícita.
- Tags, sinais, insights e status de sync não são fontes críticas.
- Nenhuma resposta de sync libera venda, abate, leite ou aptidão operacional.

## Ambiente e rollout

| Item | Estado confirmado |
|---|---|
| Supabase staging | `zqloazqzhwauamcejmuz` — backend compartilhado, não isolado |
| Produção | `zqloazqzhwauamcejmuz` — não alterada |
| Gate sanitário remoto | Desligado |
| Feature flag local | `false` |
| Rollout para usuários | Não autorizado |
| Fixtures sintéticas residuais | Zero |

`STAGING_PRODUCTION_BACKEND = SHARED` e `ENVIRONMENT_ISOLATION = BLOCKED`. Nenhuma promoção
remota está autorizada. Este documento não registra credenciais, secrets, tokens ou dados
pessoais de fixtures.

## Fechamento do blocker externo — 05/10/2026

`SANITARIO_V2_E2E_PLATFORM_BLOCKED = CLOSED` após PT409, PostgREST 14.18 e E2E remoto stale de `replace_agenda_animals`. PR #176 integrada; migration PT409 remota aplicada; PostgreSQL 17.11.0.002 e Edge ACTIVE v27. Ver [evidência canônica](../context/PROJECT_STATUS.md#recertificação-remota-stale-sanitário-v2--05102026).

PostgreSQL retornou PT409; HTTP retornou 409 em 463 ms; supabase-js retornou PT409 em 71 ms com um fetch; Edge retornou CONFLICT, reason canônico, current_revision=1 e retryable=false. Logs: três PT409, três virtual transactions, uma tentativa por RPC, sem retry storm. Agenda/target preservados, nenhum Evento, closure ou ledger stale, cleanup zero.

Historicamente, PostgreSQL produzia `40001`, mas Edge/PostgREST/gateway expirava e retornava `RETRYABLE / SANITARIO_RPC_TIMEOUT`. Esse incidente foi superado no cenário stale certificado. Warning de collation 153.120 → 153.121 não impediu os probes e não foi corrigido.

Gate remoto `OFF`, flag `false`, rollout `NOT_AUTHORIZED` e importação real não autorizada permanecem preservados. Demais RPCs não foram exercitadas; não houve regressão completa nem fechamento de F24. Produção não foi alterada e nenhuma nova fase foi criada.

## Validações registradas nos incrementos recentes

- migration expand e sentinelas SQL;
- rebaseline completo do staging;
- baseline funcional Supabase;
- testes focados do `sync-batch`;
- `deno check` e `deno fmt --check`;
- testes focados do worker/reconcile;
- testes do cutover e pull;
- suíte local completa, lint e build nos respectivos incrementos;
- limpeza remota com zero fixtures sintéticas residuais.

## Recertificação mínima de `BLOCKED_DEPENDENCY`

O staging `zqloazqzhwauamcejmuz` recebeu o `sync-batch` v20 com `verify_jwt=true`. No único batch sintético, o fato deliberadamente inválido retornou `REJECTED` e o movimento dependente retornou `BLOCKED_DEPENDENCY / SANITARIO_INVENTORY_FACTUAL_OPERATION_REQUIRED`. Não houve Evento, detalhe, relação, ledger ou movimento persistido; o saldo permaneceu `10.000`. O cleanup removeu usuário Auth, fazenda, membership, animal, insumo, lote e gate, com zero gates habilitados ao final. O defeito de dependência está encerrado; naquele momento, o conflito `SQLSTATE 40001` continuava como bloqueio externo independente, fechado posteriormente em 05/10/2026.

No incremento 3.8 foram reexecutados: preflight e validação agregada, testes focados do domínio/sync, suíte completa com 2.241 testes em 310 arquivos, lint, build, `deno fmt --check`, `deno check --no-lock` e baseline funcional Supabase com 5/5 verificações. Não houve migration, alteração de RPC, deploy ou push.

Este handoff registra resultados já executados; não afirma que essas validações foram reexecutadas por uma alteração puramente documental.

## Resultado do incremento 3.8

Fatos confirmados:

- UUID e identidades de operação são gerados na origem e enfileirados na fila compartilhada;
- existe registro na tabela factual `event_eventos`/`eventos`, classificado como `standalone_fact`; ele não é Evento de execução `primary_execution`;
- referência presente, classe e cobertura são validações estruturais e não autenticam o conteúdo do documento;
- `external_declared` não comprova; documento sem referência permanece fail-closed; `external_documented` apoia somente a cobertura declarada;
- o cutover com contexto de ativação faz backfill idempotente dos históricos locais elegíveis criados com o gate desligado, inclusive quando o manifesto já está `APPLIED`;
- a relação Evento–Animal canônica é exclusiva quando existe; fallback legado ocorre somente na ausência dela, sem união ou duplicidade;
- o fingerprint cobre evento, detalhe e relações completos; alteração de referência, cobertura ou snapshot crítico com a mesma identidade produz conflito, não replay;
- pull incremental/idempotente protege conjuntamente evento, detalhe e relação de operação local pendente, inclusive contra tombstone remoto parcial;
- replay, conflito de conteúdo, sucesso parcial e divergência de tenant estão cobertos;
- não são criados Agenda, `primary_execution`, movimento de estoque, carência ou autorização operacional;
- nenhuma migration ou ampliação da RPC foi necessária.

O incremento 3.8 não introduziu recálculo global após todos os pulls; essa integração foi realizada posteriormente no item 3.13.

## Resultado do incremento 3.9

Fatos confirmados:

- execução sanitária `primary_execution` persiste evento, detalhe, relações, movimento, saldo local e fila no mesmo limite transacional Dexie;
- o movimento reutiliza `insumo_movimentacoes` e permanece ligado ao Evento por `source_evento_id`;
- o gesto inicial ordena fato antes do movimento; em retry isolado, o servidor exige ledger factual confirmado e valida fazenda, natureza, produto, insumo, lote, quantidade e unidade antes do INSERT;
- Agenda, closure administrativa, `standalone_fact`, `external_declared` e `external_documented` não são elegíveis;
- replay por identidade ou chave lógica compara fingerprint canônico; conteúdo idêntico é no-op e conteúdo divergente é conflito;
- pull de `insumo_movimentacoes` é incremental, idempotente e protege operação local pendente, inclusive contra tombstone parcial;
- sucesso parcial e retry continuam preservando resultado individual; saldo confirmado não é reaplicado;
- schema, migrations, RPCs, `db.ts`, `tableMap.ts` e `syncWorker.ts` permaneceram inalterados;
- nenhuma carência nova, Conformidade recalculada ou autorização de venda, abate ou leite foi criada.

Validação local concluída com testes focados, suíte completa, lint, build, Deno fmt/check e baseline funcional Supabase 5/5. O movimento e seu `BLOCKED_DEPENDENCY` foram posteriormente certificados no staging; `SANITARIO_V2_E2E_PLATFORM_BLOCKED` era a pendência externa daquele baseline; status posterior `CLOSED` em 05/10/2026, sem autorizar rollout.

## Resultado do incremento 3.13

Fatos confirmados:

- o pull de cutover busca as fontes sanitárias ordenadas e somente grava depois que todas respondem sem erro;
- agenda, alvos, Evento, detalhe, relações com animais, movimentos e closures são mesclados em uma única transação Dexie;
- a Conformidade é reconstruída após esse commit, diretamente das fontes locais filtradas por `fazenda_id`, sem persistir uma fonte primária paralela;
- cursor incremental, idempotência e proteção de operação local pendente foram preservados;
- falha de fonte não produz estado factual parcial nem recálculo;
- o recálculo declara e testa ausência de criação de Agenda, Evento, estoque, carência e autorização operacional;
- não houve migration, RPC, alteração de schema Dexie, `tableMap`, `syncWorker`, gate, deploy ou push.

Validação local concluída com 45 testes focados, suíte completa, lint, build e baseline funcional Supabase 5/5. O `rtk` não estava disponível; os comandos equivalentes foram executados diretamente. Warnings existentes de Browserslist, chunking e imports mistos do Dexie não bloquearam o build.

## Resultado do item 4

Fatos confirmados:

- `eventos_sanitario.produto_snapshot` permanece a única persistência factual do snapshot do produto executado;
- o núcleo tipado do item 4 contém produto executado e evidência por campo; o `withdrawalSnapshot` permanece uma extensão separada, materializada posteriormente pelo item 6;
- evidência `covers` exige produto, fonte e versão atuais, cobertura exata, vínculo produto–fonte, regra técnica e aplicabilidade determinística ao animal; cobertura ausente, ambígua ou divergente permanece não comprovada;
- dose e via factuais nunca são substituídas pelo catálogo, e produto planejado, Agenda, closure ou Protocolo isolado não criam snapshot factual;
- o snapshot é gravado atomicamente com o detalhe e a fila existentes, participa do fingerprint remoto e faz round-trip pelo pull sem sobrescrever operação local pendente;
- a validação remota foi adicionada antes da RPC existente e preserva replay por ledger; nenhuma migration, nova coluna, RPC ou segunda fonte de verdade foi criada;
- estoque, Conformidade, carência, autorização operacional, gates e rollout permaneceram inalterados.

Validação local concluída com testes focados, suíte completa, lint, build, Deno fmt/check, gate local agregado e baseline funcional Supabase 5/5. O `rtk` não estava disponível; foram usados os comandos equivalentes diretamente.

## Resultado do item 5

Fatos confirmados:

- correção sanitária cria novo Evento factual vinculado e nunca altera o Evento original;
- cadeia linear é determinística; ramificação permanece conflito explícito, sem last-write-wins;
- correções técnicas congelam snapshot próprio; correção somente de custo preserva carência e significado sanitário;
- replay idêntico é no-op, identidade divergente é conflito, retry mantém identidades e rollback não deixa persistência parcial;
- correções comuns não criam estoque nem estorno; compensações continuam nos gestures especializados.

## Resultado do item 6

Fatos confirmados:

- carência operacional depende exclusivamente do Evento factual, produto executado, `produto_snapshot`, `withdrawalSnapshot` e fonte forte com cobertura explícita para o campo;
- estados calculado, ausência explícita, desconhecido, ambíguo e não permitido são semanticamente distintos;
- carne e leite são independentes por animal; aptidão ausente, produto não identificado ou catálogo insuficiente permanecem desconhecidos;
- períodos em horas usam duração exata desde o fato; períodos em dias usam data nominal em `America/Sao_Paulo` e término inclusivo no fim do dia;
- cada Evento mantém seu snapshot; correções projetam o estado vigente pela cadeia factual do item 5;
- round-trip preserva fonte, versão, cobertura e cálculo; retry reutiliza o snapshot persistido;
- carência encerrada não autoriza venda, abate, leite, movimentação ou qualquer operação comercial.

## Hardening integrado local

Fatos confirmados:

- 166 testes focados dos cinco incrementos e das fronteiras sanitário/offline/`sync-batch` passaram;
- suíte completa, lint, build, baseline funcional Supabase 5/5, validador agregado e Deno fmt/check passaram;
- a cobertura existente satisfez a matriz integrada; nenhum defeito de código ou lacuna que exigisse novo teste foi encontrado;
- não houve mudança em migration, RPC, RLS, schema Dexie, UI, gates ou rollout;
- o timeout inicial da suíte completa não foi falha funcional: a mesma suíte foi reexecutada integralmente e aprovada.

## Transição oficial

```txt
Fase 12 — desenvolvimento técnico concluído
→ Fase 13 — Reprodução Operacional v1
```

O ciclo Dexie completo permanece coberto pela certificação local existente e não exige novo E2E remoto apenas para renovar evidência. O rollout sanitário continua separado, sem autorização para workaround do 40001, aumento de timeout ou reescrita preventiva.
